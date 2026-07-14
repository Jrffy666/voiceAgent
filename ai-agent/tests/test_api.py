from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from qwen_api.app import (
    ChatCompletionRequest,
    GenerationResult,
    ModelBusyError,
    ModelNotFoundError,
    ToolCallParseError,
    build_model_messages,
    create_app,
    parse_assistant_output,
)


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "Get weather",
            "parameters": {
                "type": "object",
                "properties": {"city": {"type": "string"}},
                "required": ["city"],
            },
        },
    }
]
TEST_API_KEY = "test-secret-0123456789-abcdefghij"


class FakeRuntime:
    def __init__(self, text: str = "你好") -> None:
        self.text = text
        self.current_model: str | None = None
        self.device: str | None = None
        self.ready = False
        self.busy = False

    def startup(self) -> None:
        self.current_model = "qwen3.5-2b"
        self.device = "mock"
        self.ready = True

    def shutdown(self) -> None:
        self.ready = False

    def list_models(self) -> list[str]:
        return ["qwen3.5-0.8b", "qwen3.5-2b"]

    def switch_model(self, model_id: str) -> None:
        if model_id not in self.list_models():
            raise ModelNotFoundError(f"unknown model '{model_id}'")
        self.current_model = model_id

    def generate(self, request: ChatCompletionRequest) -> GenerationResult:
        if self.busy:
            raise ModelBusyError("model is busy; retry later")
        if request.model != self.current_model:
            raise ModelNotFoundError(f"model '{request.model}' is not loaded")
        return GenerationResult(text=self.text, prompt_tokens=8, completion_tokens=3)


def auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TEST_API_KEY}"}


def request_with_tools(**changes) -> ChatCompletionRequest:
    payload = {
        "model": "qwen3.5-2b",
        "messages": [{"role": "user", "content": "weather?"}],
        "tools": TOOLS,
        "tool_choice": "auto",
    }
    payload.update(changes)
    return ChatCompletionRequest.model_validate(payload)


@pytest.mark.parametrize("invalid_key", [None, "too-short"])
def test_startup_requires_strong_api_key(
    monkeypatch: pytest.MonkeyPatch,
    invalid_key: str | None,
) -> None:
    monkeypatch.delenv("QWEN_API_KEY", raising=False)
    with pytest.raises(RuntimeError, match="QWEN_API_KEY"):
        with TestClient(create_app(runtime=FakeRuntime(), api_key=invalid_key)):
            pass


def test_health_public_and_api_requires_valid_bearer_key() -> None:
    app = create_app(runtime=FakeRuntime(), api_key=TEST_API_KEY)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        missing = client.get("/v1/models")
        wrong = client.get("/v1/models", headers={"Authorization": "Bearer wrong"})
        valid = client.get("/v1/models", headers=auth())
    assert missing.status_code == wrong.status_code == 401
    assert missing.headers["www-authenticate"] == "Bearer"
    assert valid.json()["data"][1]["id"] == "qwen3.5-2b"


def test_non_stream_chat_completion_shape() -> None:
    app = create_app(runtime=FakeRuntime("这是回答"), api_key=TEST_API_KEY)
    with TestClient(app) as client:
        response = client.post(
            "/v1/chat/completions",
            headers=auth(),
            json={"model": "qwen3.5-2b", "messages": [{"role": "user", "content": "你好"}]},
        )
    body = response.json()
    assert response.status_code == 200
    assert body["object"] == "chat.completion"
    assert body["choices"][0]["message"] == {"role": "assistant", "content": "这是回答"}
    assert body["usage"] == {"prompt_tokens": 8, "completion_tokens": 3, "total_tokens": 11}


def test_stream_chat_completion_has_deltas_finish_and_done() -> None:
    app = create_app(runtime=FakeRuntime("streamed answer"), api_key=TEST_API_KEY)
    with TestClient(app) as client:
        response = client.post(
            "/v1/chat/completions",
            headers=auth(),
            json={
                "model": "qwen3.5-2b",
                "messages": [{"role": "user", "content": "hello"}],
                "stream": True,
                "stream_options": {"include_usage": True},
            },
        )
    events = [line.removeprefix("data: ") for line in response.text.splitlines() if line.startswith("data: ")]
    chunks = [json.loads(event) for event in events[:-1]]
    assert response.headers["content-type"].startswith("text/event-stream")
    assert events[-1] == "[DONE]"
    assert chunks[0]["choices"][0]["delta"] == {"role": "assistant"}
    assert chunks[-2]["choices"][0]["finish_reason"] == "stop"
    assert chunks[-1]["usage"]["total_tokens"] == 11


@pytest.mark.parametrize(
    "raw",
    [
        '<tool_call><function=get_weather><parameter=city>Shanghai</parameter></function></tool_call>',
        '{"tool_calls":[{"name":"get_weather","arguments":{"city":"Shanghai"}}]}',
    ],
)
def test_qwen_and_json_tool_calls_become_openai_tool_calls(raw: str) -> None:
    output = parse_assistant_output(raw, request_with_tools())
    call = output.tool_calls[0]
    assert call["type"] == "function"
    assert call["function"]["name"] == "get_weather"
    assert json.loads(call["function"]["arguments"]) == {"city": "Shanghai"}


def test_sync_and_stream_tool_call_shapes() -> None:
    raw = '<tool_call><function=get_weather><parameter=city>Shanghai</parameter></function></tool_call>'
    app = create_app(runtime=FakeRuntime(raw), api_key=TEST_API_KEY)
    payload = {
        "model": "qwen3.5-2b",
        "messages": [{"role": "user", "content": "weather?"}],
        "tools": TOOLS,
    }
    with TestClient(app) as client:
        sync = client.post("/v1/chat/completions", headers=auth(), json=payload)
        stream = client.post("/v1/chat/completions", headers=auth(), json={**payload, "stream": True})
    choice = sync.json()["choices"][0]
    assert choice["finish_reason"] == "tool_calls"
    assert choice["message"]["tool_calls"][0]["function"]["name"] == "get_weather"
    stream_events = [
        json.loads(line.removeprefix("data: "))
        for line in stream.text.splitlines()
        if line.startswith("data: {")
    ]
    assert any("tool_calls" in event["choices"][0]["delta"] for event in stream_events)
    assert stream_events[-1]["choices"][0]["finish_reason"] == "tool_calls"
    assert stream.text.rstrip().endswith("data: [DONE]")


def test_unknown_or_missing_required_tool_call_is_rejected() -> None:
    with pytest.raises(ToolCallParseError, match="unknown tool"):
        parse_assistant_output('{"name":"delete_database","arguments":{}}', request_with_tools())
    with pytest.raises(ToolCallParseError, match="required tool call"):
        parse_assistant_output("plain answer", request_with_tools(tool_choice="required"))


def test_admin_switch_is_authenticated_and_model_busy_is_limited() -> None:
    runtime = FakeRuntime()
    app = create_app(runtime=runtime, api_key=TEST_API_KEY)
    with TestClient(app) as client:
        assert client.post("/admin/model", json={"model": "qwen3.5-0.8b"}).status_code == 401
        assert client.post("/admin/model", headers=auth(), json={"model": "qwen3.5-0.8b"}).status_code == 200
        runtime.current_model = "qwen3.5-2b"
        runtime.busy = True
        busy = client.post(
            "/v1/chat/completions",
            headers=auth(),
            json={"model": "qwen3.5-2b", "messages": [{"role": "user", "content": "hello"}]},
        )
    assert busy.status_code == 429


def test_request_body_and_message_limits() -> None:
    app = create_app(runtime=FakeRuntime(), api_key=TEST_API_KEY, max_body_bytes=128)
    with TestClient(app) as client:
        too_large = client.post("/v1/chat/completions", headers=auth(), content=b"x" * 129)
    assert too_large.status_code == 413
    assert too_large.json()["error"]["code"] == "request_too_large"
    with pytest.raises(ValueError):
        ChatCompletionRequest.model_validate(
            {"model": "qwen3.5-2b", "messages": [{"role": "user", "content": "x"}] * 65}
        )
    with pytest.raises(ValueError):
        ChatCompletionRequest.model_validate(
            {"model": "qwen3.5-2b", "messages": [{"role": "user", "content": "x" * 32_769}]}
        )


def test_no_business_prompt_is_injected() -> None:
    request = request_with_tools(
        messages=[
            {"role": "developer", "content": "Use concise answers."},
            {"role": "user", "content": "Hello"},
        ]
    )
    messages = build_model_messages(request)
    assert messages[0]["content"] == "Use concise answers."
    assert all("visitor" not in str(message).lower() for message in messages)
