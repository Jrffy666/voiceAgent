from __future__ import annotations

import os
import sys
import traceback
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[2]
LOG_DIR = PROJECT_ROOT / "voice-media" / "output"
LOG_DIR.mkdir(parents=True, exist_ok=True)

stdout_log = open(LOG_DIR / "tts-service.out.log", "a", encoding="utf-8", buffering=1)
stderr_log = open(LOG_DIR / "tts-service.err.log", "a", encoding="utf-8", buffering=1)
sys.stdout = stdout_log
sys.stderr = stderr_log


def main() -> int:
    os.chdir(PROJECT_ROOT)
    try:
        import uvicorn
        from tts_server import app

        uvicorn.run(
            app,
            host=os.environ.get("TTS_HOST", "127.0.0.1"),
            port=int(os.environ.get("TTS_PORT", "8002")),
        )
    except BaseException:
        traceback.print_exc()
        raise
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
