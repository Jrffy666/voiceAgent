from __future__ import annotations

import faulthandler
import os
import sys
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
NUMBA_CACHE_DIR = PROJECT_ROOT / "voice-media" / "output" / "numba-cache"
NUMBA_CACHE_DIR.mkdir(parents=True, exist_ok=True)

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("NUMBA_CACHE_DIR", str(NUMBA_CACHE_DIR))

faulthandler.enable(file=sys.stderr)
faulthandler.dump_traceback_later(60, repeat=True, file=sys.stderr)


def timed_import(name: str, code: str) -> None:
    print(f"[start] {name}", flush=True)
    started_at = time.perf_counter()
    exec(code, globals(), globals())
    print(f"[ok] {name} {time.perf_counter() - started_at:.3f}s", flush=True)


timed_import("torch", "import torch")
timed_import("soundfile", "import soundfile")
timed_import("transformers", "import transformers")
timed_import("qwen_tts package", "import qwen_tts")
timed_import("qwen_tts core", "import qwen_tts.core.models")
timed_import(
    "qwen_tts tokenizer",
    "from qwen_tts.inference.qwen3_tts_tokenizer import Qwen3TTSTokenizer",
)
timed_import(
    "qwen_tts model",
    "from qwen_tts.inference.qwen3_tts_model import Qwen3TTSModel",
)

faulthandler.cancel_dump_traceback_later()
print("[done] import diagnostics passed", flush=True)
