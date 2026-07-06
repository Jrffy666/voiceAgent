import gc
import os
import time
import uuid
from pathlib import Path
from threading import Lock

import torch
from fastapi import FastAPI, HTTPException
from transformers import AutoModelForCausalLM, AutoTokenizer

from voice_agent.agent.visitor_agent import build_agent_prompt, run_agent_turn
from voice_agent.schemas import (
    AiAgentChatRequest,
    AiAgentChatResponse,
    HealthResponse,
    ModelInfo,
    ModelsResponse,
    SwitchModelRequest,
    SwitchModelResponse,
)


AI_AGENT_DIR = Path(__file__).resolve().parents[3]
MODELS_DIR = AI_AGENT_DIR / "models"
DEFAULT_MODEL_ID = os.getenv("QWEN_MODEL_ID", "qwen3.5-2b")

app = FastAPI(title="Local Qwen Visitor Agent", version="0.1.0")

tokenizer = None
model = None
model_device = None
current_model_id = None
current_model_path = None
model_lock = Lock()


def discover_models() -> dict[str, Path]:
    if not MODELS_DIR.exists():
        return {}
    return {
        item.name: item
        for item in sorted(MODELS_DIR.iterdir())
        if item.is_dir() and (item / "config.json").exists()
    }


def get_model_path(model_id: str) -> Path:
    models = discover_models()
    model_path = models.get(model_id)
    if model_path is None:
        available = ", ".join(models) or "none"
        raise HTTPException(status_code=404, detail=f"Unknown model_id '{model_id}'. Available: {available}")
    return model_path


def unload_current_model() -> None:
    global tokenizer, model, model_device, current_model_id, current_model_path

    tokenizer = None
    model = None
    model_device = None
    current_model_id = None
    current_model_path = None
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()
        torch.cuda.ipc_collect()


def load_model(model_id: str) -> None:
    global tokenizer, model, model_device, current_model_id, current_model_path

    model_path = get_model_path(model_id)
    if not model_path.exists():
        raise FileNotFoundError(f"Model directory not found: {model_path}")

    unload_current_model()

    tokenizer = AutoTokenizer.from_pretrained(
        str(model_path),
        local_files_only=True,
        trust_remote_code=True,
    )

    if torch.cuda.is_available():
        model = AutoModelForCausalLM.from_pretrained(
            str(model_path),
            dtype="auto",
            device_map="auto",
            local_files_only=True,
            trust_remote_code=True,
        )
    else:
        model = AutoModelForCausalLM.from_pretrained(
            str(model_path),
            dtype=torch.float32,
            local_files_only=True,
            trust_remote_code=True,
        )
        model.to("cpu")

    model.eval()
    model_device = str(next(model.parameters()).device)
    current_model_id = model_id
    current_model_path = model_path


@app.on_event("startup")
def startup() -> None:
    with model_lock:
        load_model(DEFAULT_MODEL_ID)
    print(f"Qwen model loaded from {current_model_path}")
    print(f"Model device: {model_device}")


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    return HealthResponse(
        status="ok" if model is not None else "loading",
        model_loaded=model is not None,
        model_device=model_device,
        model_path=str(current_model_path or get_model_path(DEFAULT_MODEL_ID)),
        model_id=current_model_id,
    )


@app.get("/models", response_model=ModelsResponse)
def list_models() -> ModelsResponse:
    models = [
        ModelInfo(
            model_id=model_id,
            path=str(model_path),
            is_loaded=model_id == current_model_id,
        )
        for model_id, model_path in discover_models().items()
    ]
    return ModelsResponse(
        current_model_id=current_model_id,
        current_model_device=model_device,
        models=models,
    )


@app.get("/model", response_model=ModelInfo)
def get_current_model() -> ModelInfo:
    if current_model_id is None or current_model_path is None:
        raise HTTPException(status_code=503, detail="No model loaded")
    return ModelInfo(
        model_id=current_model_id,
        path=str(current_model_path),
        is_loaded=True,
    )


@app.post("/model", response_model=SwitchModelResponse)
def switch_model(request: SwitchModelRequest) -> SwitchModelResponse:
    if not model_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Model is busy; retry later")
    try:
        if request.model_id == current_model_id and model is not None:
            return SwitchModelResponse(
                status="already_loaded",
                model_id=current_model_id,
                model_device=model_device or "unknown",
                model_path=str(current_model_path),
            )

        load_model(request.model_id)
        return SwitchModelResponse(
            status="loaded",
            model_id=current_model_id or request.model_id,
            model_device=model_device or "unknown",
            model_path=str(current_model_path),
        )
    finally:
        model_lock.release()


@app.post("/chat", response_model=AiAgentChatResponse)
def chat(request: AiAgentChatRequest) -> AiAgentChatResponse:
    if not model_lock.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Model is busy; retry later")
    try:
        if model is None or tokenizer is None:
            raise HTTPException(status_code=503, detail="Model is not loaded yet")

        started_at = time.perf_counter()
        session_id = request.session_id or str(uuid.uuid4())

        messages = build_agent_prompt(request)
        text = tokenizer.apply_chat_template(
            messages,
            tokenize=False,
            add_generation_prompt=True,
        )
        inputs = tokenizer([text], return_tensors="pt").to(model.device)

        generation_tokens = min(request.max_new_tokens, 192)

        with torch.no_grad():
            outputs = model.generate(
                **inputs,
                max_new_tokens=generation_tokens,
                do_sample=False,
                repetition_penalty=1.05,
                pad_token_id=tokenizer.eos_token_id,
            )

        reply_ids = outputs[0][inputs.input_ids.shape[-1] :]
        raw_model_output = tokenizer.decode(reply_ids, skip_special_tokens=True).strip()

        loaded_model_id = current_model_id or "unknown"
        loaded_model_device = model_device or "unknown"
    finally:
        model_lock.release()

    agent_result = run_agent_turn(request=request, raw_model_output=raw_model_output)
    latency_ms = round((time.perf_counter() - started_at) * 1000)

    return AiAgentChatResponse(
        session_id=session_id,
        reply=agent_result.reply,
        intent=agent_result.intent,
        correction_target=agent_result.correction_target,
        fields=agent_result.fields,
        latency_ms=latency_ms,
        model_device=loaded_model_device,
        model_id=loaded_model_id,
        raw_model_output=raw_model_output,
    )
