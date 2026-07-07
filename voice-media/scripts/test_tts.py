from __future__ import annotations

import argparse
import os
import re
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
NUMBA_CACHE_DIR = PROJECT_ROOT / "voice-media" / "output" / "numba-cache"
NUMBA_CACHE_DIR.mkdir(parents=True, exist_ok=True)

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("NUMBA_CACHE_DIR", str(NUMBA_CACHE_DIR))

import soundfile as sf
import torch


DEFAULT_MODEL_DIR = PROJECT_ROOT / "voice-media" / "models" / "qwen3-tts" / "0.6b-custom-voice"
DEFAULT_OUTPUT_DIR = PROJECT_ROOT / "voice-media" / "output" / "tts-eval"

DEFAULT_TEXTS = [
    "\u60a8\u597d\uff0c\u8bf7\u95ee\u8f66\u724c\u53f7\u591a\u5c11\uff0c\u4eca\u5929\u627e\u54ea\u5bb6\u516c\u53f8\uff0c\u4ec0\u4e48\u4e8b\u513f\uff1f",
    "\u6536\u5230\uff0c\u624b\u673a\u53f7\u65b9\u4fbf\u7559\u4e00\u4e0b\u5417\uff1f",
    "\u597d\u7684\uff0c\u6caaA12345\uff0c\u84dd\u8272\u9c7c\u9cde\u9001\u8d27\uff0c\u5df2\u901a\u77e5\u95e8\u536b\uff0c\u8bf7\u7a0d\u7b49\u653e\u884c\u3002",
    "\u4e0d\u597d\u610f\u601d\uff0c\u6211\u6ca1\u542c\u6e05\u8f66\u724c\u53f7\uff0c\u60a8\u80fd\u518d\u8bf4\u4e00\u904d\u5417\uff1f",
]

DEFAULT_SPEAKERS = ["Vivian", "Serena", "Uncle_Fu", "Dylan", "Eric", "Ryan", "Aiden", "Ono_Anna", "Sohee"]


def safe_filename(value: str) -> str:
    value = re.sub(r"[^A-Za-z0-9_.-]+", "_", value.strip())
    return value.strip("_") or "sample"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Generate Qwen3-TTS samples for local voice evaluation.")
    parser.add_argument("--model-dir", default=str(DEFAULT_MODEL_DIR), help="Local Qwen3-TTS model directory.")
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR), help="Directory for generated wav files.")
    parser.add_argument("--speaker", action="append", dest="speakers", help="Speaker to test. Can be repeated.")
    parser.add_argument("--text", action="append", dest="texts", help="Text to synthesize. Can be repeated.")
    parser.add_argument("--instruct", default=None, help="Optional style instruction for Qwen3-TTS CustomVoice.")
    parser.add_argument("--language", default="Chinese", help="Qwen3-TTS language name.")
    parser.add_argument("--dtype", choices=["float16", "bfloat16", "float32"], default="bfloat16")
    parser.add_argument("--device", default="cuda:0" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--max-new-tokens", type=int, default=None)
    parser.add_argument("--temperature", type=float, default=None)
    parser.add_argument("--top-k", type=int, default=None)
    parser.add_argument("--top-p", type=float, default=None)
    parser.add_argument("--limit-texts", type=int, default=1, help="Use the first N default texts unless --text is set.")
    parser.add_argument("--limit-speakers", type=int, default=1, help="Use the first N default speakers unless --speaker is set.")
    return parser.parse_args()


def torch_dtype(name: str) -> torch.dtype:
    if name == "float16":
        return torch.float16
    if name == "bfloat16":
        return torch.bfloat16
    return torch.float32


def main() -> int:
    args = parse_args()
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    speakers = args.speakers if args.speakers else DEFAULT_SPEAKERS[: args.limit_speakers]
    texts = args.texts if args.texts else DEFAULT_TEXTS[: args.limit_texts]

    print(f"model_dir={args.model_dir}", flush=True)
    print(f"output_dir={output_dir}", flush=True)
    print(f"device={args.device}", flush=True)
    print(f"dtype={args.dtype}", flush=True)
    print(f"speakers={speakers}", flush=True)
    print(f"text_count={len(texts)}", flush=True)
    if args.instruct:
        print(f"instruct={args.instruct}", flush=True)

    import_started_at = time.perf_counter()
    from qwen_tts import Qwen3TTSModel

    print(f"import_qwen_tts_sec={time.perf_counter() - import_started_at:.3f}", flush=True)

    load_started_at = time.perf_counter()
    model = Qwen3TTSModel.from_pretrained(
        args.model_dir,
        device_map=args.device,
        dtype=torch_dtype(args.dtype),
    )
    print(f"load_model_sec={time.perf_counter() - load_started_at:.3f}", flush=True)

    total_started_at = time.perf_counter()
    gen_kwargs = {
        "max_new_tokens": args.max_new_tokens,
        "temperature": args.temperature,
        "top_k": args.top_k,
        "top_p": args.top_p,
    }
    gen_kwargs = {key: value for key, value in gen_kwargs.items() if value is not None}
    sample_index = 0
    for speaker in speakers:
        for text_index, text in enumerate(texts, start=1):
            sample_index += 1
            started_at = time.perf_counter()
            wavs, sample_rate = model.generate_custom_voice(
                text=text,
                language=args.language,
                speaker=speaker,
                instruct=args.instruct.strip() if args.instruct else None,
                **gen_kwargs,
            )
            elapsed = time.perf_counter() - started_at
            style_suffix = "_instruct" if args.instruct else ""
            filename = f"{sample_index:02d}_{safe_filename(speaker)}_text{text_index}{style_suffix}.wav"
            output_path = output_dir / filename
            sf.write(output_path, wavs[0], sample_rate)
            duration_sec = len(wavs[0]) / float(sample_rate)
            print(
                f"generated speaker={speaker} text_index={text_index} "
                f"gen_sec={elapsed:.3f} audio_sec={duration_sec:.3f} sr={sample_rate} file={output_path}",
                flush=True,
            )

    print(f"total_sec={time.perf_counter() - total_started_at:.3f}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
