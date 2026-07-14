from __future__ import annotations

import gc
import json
import os
import re
import secrets
import threading
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, AsyncIterator, Literal, Protocol

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from starlette.concurrency import run_in_threadpool
from starlette.types import ASGIApp, Message, Receive, Scope, Send


PROJECT_DIR = Path(__file__).resolve().parents[2]
DEFAULT_MODEL = "qwen3.5-2b"
DEFAULT_MAX_BODY_BYTES = 256 * 1024
MIN_API_KEY_LENGTH = 32


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TextContentPart(StrictModel):
    type: Literal["text"]
    text: str = Field(min_length=1, max_length=32_768)


class FunctionCall(StrictModel):
    name: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    arguments: str = Field(default="{}", max_length=65_536)


class AssistantToolCall(StrictModel):
    id: str = Field(min_length=1, max_length=128)
    type: Literal["function"] = "function"
    function: FunctionCall


class ChatMessage(StrictModel):
    role: Literal["system", "developer", "user", "assistant", "tool"]
    content: str | list[TextContentPart] | None = Field(default=None)
    name: str | None = Field(default=None, max_length=64)
    tool_call_id: str | None = Field(default=None, max_length=128)
    tool_calls: list[AssistantToolCall] | None = Field(default=None, max_length=16)

    @model_validator(mode="after")
    def validate_role_fields(self) -> "ChatMessage":
        if isinstance(self.content, str) and len(self.content) > 32_768:
            raise ValueError("message content exceeds 32768 characters")
        if self.role == "tool" and not self.tool_call_id:
            raise ValueError("tool messages require tool_call_id")
        if self.role != "assistant" and self.tool_calls:
            raise ValueError("tool_calls are only valid on assistant messages")
        if self.content is None and not (self.role == "assistant" and self.tool_calls):
            raise ValueError("content cannot be null for this message")
        return self


class FunctionDefinition(StrictModel):
    name: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    description: str | None = Field(default=None, max_length=4_096)
    parameters: dict[str, Any] = Field(default_factory=lambda: {"type": "object", "properties": {}})


class ToolDefinition(StrictModel):
    type: Literal["function"] = "function"
    function: FunctionDefinition


class NamedToolChoiceFunction(StrictModel):
    name: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")


class NamedToolChoice(StrictModel):
    type: Literal["function"] = "function"
    function: NamedToolChoiceFunction


class StreamOptions(StrictModel):
    include_usage: bool = False


class ChatCompletionRequest(StrictModel):
    model: str = Field(default=DEFAULT_MODEL, min_length=1, max_length=128)
    messages: list[ChatMessage] = Field(min_length=1, max_length=64)
    max_tokens: int | None = Field(default=None, ge=1, le=2_048)
    max_completion_tokens: int | None = Field(default=None, ge=1, le=2_048)
    temperature: float = Field(default=0.2, ge=0, le=2)
    top_p: float = Field(default=0.95, gt=0, le=1)
    stream: bool = False
    stream_options: StreamOptions | None = None
    tools: list[ToolDefinition] | None = Field(default=None, max_length=32)
    tool_choice: Literal["none", "auto", "required"] | NamedToolChoice | None = None
    n: int = Field(default=1, ge=1, le=1)
    stop: str | list[str] | None = None
    seed: int | None = None
    user: str | None = Field(default=None, max_length=256)

    @model_validator(mode="after")
    def validate_request(self) -> "ChatCompletionRequest":
        if self.max_tokens is not None and self.max_completion_tokens is not None:
            raise ValueError("use only one of max_tokens and max_completion_tokens")
        if self.tool_choice not in (None, "none") and not self.tools:
            raise ValueError("tool_choice requires tools")
        if isinstance(self.tool_choice, NamedToolChoice):
            names = {tool.function.name for tool in self.tools or []}
            if self.tool_choice.function.name not in names:
                raise ValueError("tool_choice references a function not present in tools")
        if isinstance(self.stop, list):
            if not 1 <= len(self.stop) <= 4 or any(not value or len(value) > 256 for value in self.stop):
                raise ValueError("stop must contain 1 to 4 non-empty strings of at most 256 characters")
        elif isinstance(self.stop, str) and (not self.stop or len(self.stop) > 256):
            raise ValueError("stop must contain 1 to 256 characters")
        return self

    @property
    def generation_limit(self) -> int:
        return self.max_completion_tokens or self.max_tokens or 512


class ModelSwitchRequest(StrictModel):
    model: str = Field(min_length=1, max_length=128)


class ModelNotFoundError(LookupError):
    pass


class ModelBusyError(RuntimeError):
    pass


class ToolCallParseError(ValueError):
    pass


@dataclass(frozen=True)
class GenerationResult:
    text: str
    prompt_tokens: int
    completion_tokens: int


@dataclass(frozen=True)
class ParsedAssistantOutput:
    content: str | None
    tool_calls: list[dict[str, Any]]


class Runtime(Protocol):
    current_model: str | None
    device: str | None
    ready: bool

    def startup(self) -> None: ...
    def shutdown(self) -> None: ...
    def list_models(self) -> list[str]: ...
    def switch_model(self, model_id: str) -> None: ...
    def generate(self, request: ChatCompletionRequest) -> GenerationResult: ...


def _message_text(message: ChatMessage) -> str | None:
    if message.content is None or isinstance(message.content, str):
        return message.content
    return "".join(part.text for part in message.content)


def _decode_arguments(arguments: str) -> dict[str, Any]:
    try:
        value = json.loads(arguments)
    except json.JSONDecodeError as error:
        raise ValueError("assistant tool arguments must be a JSON object") from error
    if not isinstance(value, dict):
        raise ValueError("assistant tool arguments must be a JSON object")
    return value


def build_model_messages(request: ChatCompletionRequest) -> list[dict[str, Any]]:
    system_parts: list[str] = []
    messages: list[dict[str, Any]] = []
    for message in request.messages:
        text = _message_text(message)
        if message.role in {"system", "developer"}:
            if text:
                system_parts.append(text)
            continue
        item: dict[str, Any] = {"role": message.role, "content": text or ""}
        if message.name:
            item["name"] = message.name
        if message.tool_call_id:
            item["tool_call_id"] = message.tool_call_id
        if message.tool_calls:
            item["tool_calls"] = [
                {
                    "id": call.id,
                    "type": "function",
                    "function": {
                        "name": call.function.name,
                        "arguments": _decode_arguments(call.function.arguments),
                    },
                }
                for call in message.tool_calls
            ]
        messages.append(item)

    if request.tools:
        if request.tool_choice == "required":
            system_parts.append("You must call one or more of the supplied functions for this response.")
        elif isinstance(request.tool_choice, NamedToolChoice):
            system_parts.append(
                f"You must call the supplied function named {request.tool_choice.function.name} for this response."
            )
        elif request.tool_choice == "none":
            system_parts.append("Do not call any function for this response.")
    if system_parts:
        messages.insert(0, {"role": "system", "content": "\n\n".join(system_parts)})
    return messages


def build_model_tools(request: ChatCompletionRequest) -> list[dict[str, Any]] | None:
    if not request.tools or request.tool_choice == "none":
        return None
    return [tool.model_dump(exclude_none=True) for tool in request.tools]


_THINK_BLOCK = re.compile(r"^\s*<think>.*?</think>\s*", re.DOTALL)
_TOOL_BLOCK = re.compile(r"<tool_call>\s*(.*?)\s*</tool_call>", re.DOTALL)
_FUNCTION_BLOCK = re.compile(r"<function=([^>\s]+)>\s*(.*?)\s*</function>", re.DOTALL)
_PARAMETER_BLOCK = re.compile(r"<parameter=([^>\s]+)>\s*(.*?)\s*</parameter>", re.DOTALL)


def _json_value(text: str) -> Any:
    try:
        return json.loads(text.strip())
    except json.JSONDecodeError:
        return text.strip()


def _make_tool_call(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": f"call_{uuid.uuid4().hex}",
        "type": "function",
        "function": {
            "name": name,
            "arguments": json.dumps(arguments, ensure_ascii=False, separators=(",", ":")),
        },
    }


def _parse_xml_calls(text: str) -> tuple[str | None, list[dict[str, Any]]] | None:
    blocks = list(_TOOL_BLOCK.finditer(text))
    if not blocks:
        return None
    calls: list[dict[str, Any]] = []
    for block in blocks:
        function = _FUNCTION_BLOCK.fullmatch(block.group(1).strip())
        if function is None:
            raise ToolCallParseError("invalid Qwen tool-call syntax")
        arguments = {
            match.group(1): _json_value(match.group(2))
            for match in _PARAMETER_BLOCK.finditer(function.group(2))
        }
        calls.append(_make_tool_call(function.group(1), arguments))
    prefix = text[: blocks[0].start()].strip()
    return prefix or None, calls


def _parse_json_calls(text: str) -> tuple[str | None, list[dict[str, Any]]] | None:
    candidate = text.strip()
    if candidate.startswith("```"):
        candidate = re.sub(r"^```(?:json)?\s*", "", candidate, flags=re.IGNORECASE)
        candidate = re.sub(r"\s*```$", "", candidate)
    try:
        payload = json.loads(candidate)
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict):
        return None
    raw_calls = payload.get("tool_calls")
    if raw_calls is None and "name" in payload:
        raw_calls = [payload]
    if not isinstance(raw_calls, list):
        return None

    calls: list[dict[str, Any]] = []
    for raw_call in raw_calls:
        if not isinstance(raw_call, dict):
            raise ToolCallParseError("tool_calls must contain JSON objects")
        function = raw_call.get("function", raw_call)
        if not isinstance(function, dict) or not isinstance(function.get("name"), str):
            raise ToolCallParseError("each tool call requires a function name")
        arguments = function.get("arguments", {})
        if isinstance(arguments, str):
            try:
                arguments = json.loads(arguments)
            except json.JSONDecodeError as error:
                raise ToolCallParseError("tool-call arguments must be valid JSON") from error
        if not isinstance(arguments, dict):
            raise ToolCallParseError("tool-call arguments must be a JSON object")
        calls.append(_make_tool_call(function["name"], arguments))
    content = payload.get("content")
    return content if isinstance(content, str) and content else None, calls


def parse_assistant_output(raw_text: str, request: ChatCompletionRequest) -> ParsedAssistantOutput:
    text = _THINK_BLOCK.sub("", raw_text, count=1).strip()
    allowed_names = {tool.function.name for tool in request.tools or []}
    parsed = _parse_xml_calls(text) or _parse_json_calls(text)
    if parsed is None:
        if request.tool_choice == "required" or isinstance(request.tool_choice, NamedToolChoice):
            raise ToolCallParseError("the model did not produce the required tool call")
        return ParsedAssistantOutput(content=text or None, tool_calls=[])

    content, calls = parsed
    if not request.tools or request.tool_choice == "none":
        raise ToolCallParseError("the model produced a tool call when tools were disabled")
    for call in calls:
        if call["function"]["name"] not in allowed_names:
            raise ToolCallParseError(f"the model requested unknown tool '{call['function']['name']}'")
    if isinstance(request.tool_choice, NamedToolChoice):
        expected = request.tool_choice.function.name
        if any(call["function"]["name"] != expected for call in calls):
            raise ToolCallParseError(f"the model must call '{expected}'")
    return ParsedAssistantOutput(content=content, tool_calls=calls)


class QwenRuntime:
    def __init__(self, models_dir: Path, default_model: str) -> None:
        self.models_dir = models_dir
        self.default_model = default_model
        self.tokenizer: Any = None
        self.model: Any = None
        self.current_model: str | None = None
        self.device: str | None = None
        self._lock = threading.Lock()

    @property
    def ready(self) -> bool:
        return self.model is not None and self.tokenizer is not None

    def list_models(self) -> list[str]:
        if not self.models_dir.exists():
            return []
        return [
            path.name
            for path in sorted(self.models_dir.iterdir())
            if path.is_dir() and (path / "config.json").exists()
        ]

    def startup(self) -> None:
        self.switch_model(self.default_model)

    def shutdown(self) -> None:
        with self._lock:
            self._unload()

    def _unload(self) -> None:
        self.tokenizer = None
        self.model = None
        self.current_model = None
        self.device = None
        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
                torch.cuda.ipc_collect()
        except ImportError:
            pass

    def switch_model(self, model_id: str) -> None:
        if model_id not in self.list_models():
            raise ModelNotFoundError(f"unknown model '{model_id}'")
        if not self._lock.acquire(blocking=False):
            raise ModelBusyError("model is busy; retry later")
        try:
            if self.current_model == model_id and self.ready:
                return
            import torch
            from transformers import AutoConfig, AutoModelForCausalLM, AutoModelForImageTextToText, AutoTokenizer

            model_path = self.models_dir / model_id
            next_tokenizer = AutoTokenizer.from_pretrained(
                str(model_path), local_files_only=True, trust_remote_code=True
            )
            config = AutoConfig.from_pretrained(str(model_path), local_files_only=True, trust_remote_code=True)
            architectures = getattr(config, "architectures", []) or []
            is_multimodal = getattr(config, "vision_config", None) is not None or any(
                "ForConditionalGeneration" in name for name in architectures
            )
            loader = AutoModelForImageTextToText if is_multimodal else AutoModelForCausalLM
            self._unload()
            kwargs: dict[str, Any] = {"local_files_only": True, "trust_remote_code": True}
            if torch.cuda.is_available():
                kwargs.update(dtype="auto", device_map="auto")
            else:
                kwargs["dtype"] = torch.float32
            next_model = loader.from_pretrained(str(model_path), **kwargs)
            if not torch.cuda.is_available():
                next_model.to("cpu")
            next_model.eval()
            self.tokenizer = next_tokenizer
            self.model = next_model
            self.current_model = model_id
            self.device = str(next(next_model.parameters()).device)
        finally:
            self._lock.release()

    def generate(self, request: ChatCompletionRequest) -> GenerationResult:
        if request.model != self.current_model:
            raise ModelNotFoundError(
                f"model '{request.model}' is not loaded; loaded model is '{self.current_model}'"
            )
        if not self._lock.acquire(blocking=False):
            raise ModelBusyError("model is busy; retry later")
        try:
            if not self.ready:
                raise RuntimeError("model is not loaded")
            import torch

            template_kwargs: dict[str, Any] = {
                "tokenize": False,
                "add_generation_prompt": True,
                "enable_thinking": False,
            }
            tools = build_model_tools(request)
            if tools:
                template_kwargs["tools"] = tools
            prompt = self.tokenizer.apply_chat_template(build_model_messages(request), **template_kwargs)
            inputs = self.tokenizer([prompt], return_tensors="pt").to(self.model.device)
            generation_kwargs: dict[str, Any] = {
                "max_new_tokens": request.generation_limit,
                "do_sample": request.temperature > 0,
                "pad_token_id": self.tokenizer.eos_token_id,
            }
            if request.temperature > 0:
                generation_kwargs.update(temperature=request.temperature, top_p=request.top_p)
            with torch.no_grad():
                outputs = self.model.generate(**inputs, **generation_kwargs)
            reply_ids = outputs[0][inputs.input_ids.shape[-1] :]
            text = self.tokenizer.decode(reply_ids, skip_special_tokens=True).strip()
            return GenerationResult(
                text=text,
                prompt_tokens=int(inputs.input_ids.shape[-1]),
                completion_tokens=int(reply_ids.shape[-1]),
            )
        finally:
            self._lock.release()


def _error(message: str, status_code: int, error_type: str, code: str | None = None) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content={"error": {"message": message, "type": error_type, "param": None, "code": code}},
    )


class RequestBodyLimitMiddleware:
    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("method") not in {"POST", "PUT", "PATCH"}:
            await self.app(scope, receive, send)
            return
        content_length = next(
            (value for key, value in scope.get("headers", []) if key.lower() == b"content-length"), None
        )
        if content_length is not None:
            try:
                if int(content_length) > self.max_bytes:
                    await _error(
                        f"request body exceeds {self.max_bytes} bytes", 413, "invalid_request_error", "request_too_large"
                    )(scope, receive, send)
                    return
            except ValueError:
                await _error("invalid Content-Length header", 400, "invalid_request_error")(scope, receive, send)
                return
        body = bytearray()
        more_body = True
        while more_body:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body.extend(message.get("body", b""))
            if len(body) > self.max_bytes:
                await _error(
                    f"request body exceeds {self.max_bytes} bytes", 413, "invalid_request_error", "request_too_large"
                )(scope, receive, send)
                return
            more_body = message.get("more_body", False)
        delivered = False

        async def replay() -> Message:
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}

        await self.app(scope, replay, send)


def _usage(result: GenerationResult) -> dict[str, int]:
    return {
        "prompt_tokens": result.prompt_tokens,
        "completion_tokens": result.completion_tokens,
        "total_tokens": result.prompt_tokens + result.completion_tokens,
    }


def _completion_payload(
    completion_id: str,
    created: int,
    model: str,
    output: ParsedAssistantOutput,
    result: GenerationResult,
) -> dict[str, Any]:
    message: dict[str, Any] = {"role": "assistant", "content": output.content}
    finish_reason = "stop"
    if output.tool_calls:
        message["tool_calls"] = output.tool_calls
        finish_reason = "tool_calls"
    return {
        "id": completion_id,
        "object": "chat.completion",
        "created": created,
        "model": model,
        "choices": [{"index": 0, "message": message, "logprobs": None, "finish_reason": finish_reason}],
        "usage": _usage(result),
    }


def _sse(data: dict[str, Any]) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False, separators=(',', ':'))}\n\n"


async def _stream_completion(
    completion_id: str,
    created: int,
    model: str,
    output: ParsedAssistantOutput,
    result: GenerationResult,
    include_usage: bool,
) -> AsyncIterator[str]:
    base = {"id": completion_id, "object": "chat.completion.chunk", "created": created, "model": model}
    yield _sse({**base, "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]})
    if output.content:
        for offset in range(0, len(output.content), 32):
            yield _sse(
                {
                    **base,
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"content": output.content[offset : offset + 32]},
                            "finish_reason": None,
                        }
                    ],
                }
            )
    for index, call in enumerate(output.tool_calls):
        yield _sse(
            {
                **base,
                "choices": [
                    {
                        "index": 0,
                        "delta": {"tool_calls": [{"index": index, **call}]},
                        "finish_reason": None,
                    }
                ],
            }
        )
    finish_reason = "tool_calls" if output.tool_calls else "stop"
    yield _sse({**base, "choices": [{"index": 0, "delta": {}, "finish_reason": finish_reason}]})
    if include_usage:
        yield _sse({**base, "choices": [], "usage": _usage(result)})
    yield "data: [DONE]\n\n"


def create_app(
    runtime: Runtime | None = None,
    api_key: str | None = None,
    max_body_bytes: int | None = None,
) -> FastAPI:
    selected_runtime = runtime or QwenRuntime(
        models_dir=PROJECT_DIR / "models",
        default_model=os.getenv("QWEN_MODEL_ID", DEFAULT_MODEL),
    )

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        configured_key = api_key if api_key is not None else os.getenv("QWEN_API_KEY", "")
        normalized_key = configured_key.strip()
        if len(normalized_key) < MIN_API_KEY_LENGTH:
            raise RuntimeError(
                f"QWEN_API_KEY must be set and contain at least {MIN_API_KEY_LENGTH} characters"
            )
        application.state.api_key = normalized_key
        await run_in_threadpool(selected_runtime.startup)
        try:
            yield
        finally:
            await run_in_threadpool(selected_runtime.shutdown)

    application = FastAPI(
        title="Local Qwen OpenAI-compatible API",
        version="1.0.0",
        lifespan=lifespan,
    )
    application.state.runtime = selected_runtime
    configured_limit = (
        max_body_bytes if max_body_bytes is not None else int(os.getenv("QWEN_MAX_BODY_BYTES", DEFAULT_MAX_BODY_BYTES))
    )
    if configured_limit < 1:
        raise ValueError("max body size must be positive")
    application.add_middleware(RequestBodyLimitMiddleware, max_bytes=configured_limit)

    @application.exception_handler(RequestValidationError)
    async def validation_error(_: Request, error: RequestValidationError) -> JSONResponse:
        message = "; ".join(
            f"{'.'.join(str(part) for part in item['loc'] if part != 'body')}: {item['msg']}"
            for item in error.errors()
        )
        return _error(message or "invalid request", 400, "invalid_request_error")

    @application.exception_handler(HTTPException)
    async def http_error(_: Request, error: HTTPException) -> JSONResponse:
        response = _error(str(error.detail), error.status_code, "invalid_request_error")
        if error.status_code == 401:
            response.headers["WWW-Authenticate"] = "Bearer"
        return response

    def require_api_key(request: Request, authorization: str | None = Header(default=None)) -> None:
        scheme, _, credential = (authorization or "").partition(" ")
        expected = getattr(request.app.state, "api_key", "")
        if scheme.lower() != "bearer" or not credential or not secrets.compare_digest(credential, expected):
            raise HTTPException(status_code=401, detail="invalid or missing API key")

    @application.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok" if selected_runtime.ready else "unavailable",
            "model": selected_runtime.current_model,
            "device": selected_runtime.device,
        }

    @application.get("/v1/models", dependencies=[Depends(require_api_key)])
    async def list_models() -> dict[str, Any]:
        data = [
            {"id": name, "object": "model", "created": 0, "owned_by": "local"}
            for name in selected_runtime.list_models()
        ]
        return {"object": "list", "data": data}

    @application.get("/admin/model", dependencies=[Depends(require_api_key)])
    async def current_model() -> dict[str, Any]:
        return {
            "model": selected_runtime.current_model,
            "device": selected_runtime.device,
            "ready": selected_runtime.ready,
        }

    @application.post("/admin/model", dependencies=[Depends(require_api_key)])
    async def switch_model(request: ModelSwitchRequest) -> dict[str, Any]:
        try:
            await run_in_threadpool(selected_runtime.switch_model, request.model)
        except ModelNotFoundError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except ModelBusyError as error:
            raise HTTPException(status_code=429, detail=str(error)) from error
        return {
            "status": "loaded",
            "model": selected_runtime.current_model,
            "device": selected_runtime.device,
        }

    @application.post(
        "/v1/chat/completions",
        dependencies=[Depends(require_api_key)],
        response_model=None,
    )
    async def chat_completions(request: ChatCompletionRequest) -> JSONResponse | StreamingResponse:
        try:
            result = await run_in_threadpool(selected_runtime.generate, request)
            output = parse_assistant_output(result.text, request)
        except ModelNotFoundError as error:
            raise HTTPException(status_code=404, detail=str(error)) from error
        except ModelBusyError as error:
            raise HTTPException(status_code=429, detail=str(error)) from error
        except ToolCallParseError as error:
            raise HTTPException(status_code=502, detail=f"invalid model tool-call output: {error}") from error

        completion_id = f"chatcmpl-{uuid.uuid4().hex}"
        created = int(time.time())
        model_id = selected_runtime.current_model or request.model
        if request.stream:
            include_usage = bool(request.stream_options and request.stream_options.include_usage)
            return StreamingResponse(
                _stream_completion(completion_id, created, model_id, output, result, include_usage),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )
        return JSONResponse(_completion_payload(completion_id, created, model_id, output, result))

    return application


app = create_app()
