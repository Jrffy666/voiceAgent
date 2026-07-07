from __future__ import annotations

import asyncio
import hashlib
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

PROJECT_ROOT = Path(__file__).resolve().parents[2]
MODEL_DIR = PROJECT_ROOT / "voice-media" / "models" / "qwen3-tts" / "0.6b-custom-voice"
OUTPUT_DIR = PROJECT_ROOT / "voice-media" / "output" / "tts-service"
NUMBA_CACHE_DIR = PROJECT_ROOT / "voice-media" / "output" / "numba-cache"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
NUMBA_CACHE_DIR.mkdir(parents=True, exist_ok=True)

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("NUMBA_CACHE_DIR", str(NUMBA_CACHE_DIR))

import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field


DEFAULT_INSTRUCT = (
    "\u7528\u6807\u51c6\u666e\u901a\u8bdd\u3001\u81ea\u7136\u3001\u793c\u8c8c\u3001"
    "\u6e05\u6670\u3001\u9002\u5408\u7535\u8bdd\u95e8\u5c97\u767b\u8bb0\u7684\u8bed\u6c14\u8bf4\u3002"
)
MODEL_ID = "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"
PROVIDER = "qwen3-tts"
ALLOWED_SPEAKERS = {
    "vivian": "Vivian",
    "uncle": "Uncle_Fu",
    "uncle_fu": "Uncle_Fu",
    "uncle-fu": "Uncle_Fu",
    "uncle fu": "Uncle_Fu",
}


class TtsRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1000)
    speaker: str = Field(default="Vivian", max_length=40)
    instruct: str | None = Field(default=DEFAULT_INSTRUCT, max_length=300)
    language: str = Field(default="Chinese", max_length=40)
    max_new_tokens: int | None = Field(default=None, ge=32, le=2048)
    temperature: float | None = Field(default=None, gt=0, le=2)
    top_k: int | None = Field(default=None, ge=1, le=200)
    top_p: float | None = Field(default=None, gt=0, le=1)
    force: bool = False


class TtsResponse(BaseModel):
    ok: bool
    provider: str
    model_id: str
    speaker: str
    language: str
    audio_url: str
    audio_path: str
    filename: str
    sample_rate: int
    duration_sec: float
    latency_ms: int
    cached: bool


def normalize_speaker(value: str) -> str:
    speaker = ALLOWED_SPEAKERS.get(value.strip().lower())
    if not speaker:
        allowed = sorted(set(ALLOWED_SPEAKERS.values()))
        raise HTTPException(status_code=400, detail=f"Unsupported speaker. Allowed speakers: {allowed}")
    return speaker


def torch_dtype() -> torch.dtype:
    dtype_name = os.environ.get("TTS_DTYPE", "bfloat16").strip().lower()
    if dtype_name == "float32":
        return torch.float32
    if dtype_name == "float16":
        return torch.float16
    return torch.bfloat16


def model_device() -> str:
    return os.environ.get("TTS_DEVICE") or ("cuda:0" if torch.cuda.is_available() else "cpu")


def build_cache_filename(input_data: dict[str, Any]) -> str:
    key = "|".join(f"{name}={input_data.get(name)!r}" for name in sorted(input_data))
    digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:16]
    speaker = input_data["speaker"]
    return f"{PROVIDER}_{speaker}_{digest}.wav"


def audio_metadata(path: Path) -> tuple[int, float]:
    info = sf.info(path)
    sample_rate = int(info.samplerate)
    duration_sec = float(info.frames) / float(sample_rate)
    return sample_rate, duration_sec


class QwenTtsService:
    def __init__(self) -> None:
        self.model = None
        self.loaded_at: float | None = None
        self.load_latency_ms: int | None = None
        self.device = model_device()
        self.dtype = torch_dtype()

    def load(self) -> None:
        if self.model is not None:
            return
        started_at = time.perf_counter()
        from qwen_tts import Qwen3TTSModel

        self.model = Qwen3TTSModel.from_pretrained(
            str(MODEL_DIR),
            device_map=self.device,
            dtype=self.dtype,
        )
        self.loaded_at = time.time()
        self.load_latency_ms = int((time.perf_counter() - started_at) * 1000)

    def synthesize(self, request: TtsRequest) -> TtsResponse:
        if self.model is None:
            self.load()

        text = request.text.strip()
        if not text:
            raise HTTPException(status_code=400, detail="text is required")

        speaker = normalize_speaker(request.speaker)
        instruct = request.instruct.strip() if request.instruct else None
        language = request.language.strip() or "Chinese"

        gen_kwargs = {
            "max_new_tokens": request.max_new_tokens,
            "temperature": request.temperature,
            "top_k": request.top_k,
            "top_p": request.top_p,
        }
        gen_kwargs = {key: value for key, value in gen_kwargs.items() if value is not None}
        cache_input = {
            "model": MODEL_ID,
            "speaker": speaker,
            "language": language,
            "instruct": instruct,
            "text": text,
            **gen_kwargs,
        }
        filename = build_cache_filename(cache_input)
        output_path = OUTPUT_DIR / filename

        started_at = time.perf_counter()
        cached = output_path.exists() and not request.force
        if not cached:
            wavs, sample_rate = self.model.generate_custom_voice(
                text=text,
                language=language,
                speaker=speaker,
                instruct=instruct,
                **gen_kwargs,
            )
            sf.write(output_path, wavs[0], sample_rate)

        sample_rate, duration_sec = audio_metadata(output_path)
        return TtsResponse(
            ok=True,
            provider=PROVIDER,
            model_id=MODEL_ID,
            speaker=speaker,
            language=language,
            audio_url=f"/media/tts/{filename}",
            audio_path=str(output_path),
            filename=filename,
            sample_rate=sample_rate,
            duration_sec=duration_sec,
            latency_ms=int((time.perf_counter() - started_at) * 1000),
            cached=cached,
        )


tts_service = QwenTtsService()
tts_lock = asyncio.Lock()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.to_thread(tts_service.load)
    yield


app = FastAPI(title="VoiceAgent TTS Service", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok" if tts_service.model is not None else "loading",
        "provider": PROVIDER,
        "model_id": MODEL_ID,
        "model_loaded": tts_service.model is not None,
        "model_dir": str(MODEL_DIR),
        "device": tts_service.device,
        "dtype": str(tts_service.dtype).replace("torch.", ""),
        "load_latency_ms": tts_service.load_latency_ms,
        "allowed_speakers": sorted(set(ALLOWED_SPEAKERS.values())),
        "default_speaker": "Vivian",
        "default_instruct": DEFAULT_INSTRUCT,
    }


@app.post("/tts", response_model=TtsResponse)
async def synthesize(request: TtsRequest) -> TtsResponse:
    async with tts_lock:
        return await asyncio.to_thread(tts_service.synthesize, request)


@app.get("/media/tts/{filename}")
async def get_audio(filename: str) -> FileResponse:
    audio_path = (OUTPUT_DIR / filename).resolve()
    output_root = OUTPUT_DIR.resolve()
    if output_root not in audio_path.parents or audio_path.suffix.lower() != ".wav" or not audio_path.exists():
        raise HTTPException(status_code=404, detail="audio file not found")
    return FileResponse(audio_path, media_type="audio/wav", filename=audio_path.name)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("TTS_HOST", "127.0.0.1"),
        port=int(os.environ.get("TTS_PORT", "8002")),
    )
