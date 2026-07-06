from __future__ import annotations

from pathlib import Path

from modelscope.hub.snapshot_download import snapshot_download


PROJECT_ROOT = Path(__file__).resolve().parents[2]
MODELS_DIR = PROJECT_ROOT / "voice-media" / "models"


MODELS = [
    {
        "label": "FunASR SenseVoiceSmall",
        "model_id": "iic/SenseVoiceSmall",
        "target": MODELS_DIR / "funasr" / "SenseVoiceSmall",
    },
    {
        "label": "FunASR FSMN VAD",
        "model_id": "iic/speech_fsmn_vad_zh-cn-16k-common-pytorch",
        "target": MODELS_DIR / "funasr" / "fsmn-vad",
    },
    {
        "label": "FunASR CT punctuation",
        "model_id": "iic/punc_ct-transformer_zh-cn-common-vocab272727-pytorch",
        "target": MODELS_DIR / "funasr" / "ct-punc",
    },
    {
        "label": "Qwen3-TTS tokenizer",
        "model_id": "Qwen/Qwen3-TTS-Tokenizer-12Hz",
        "target": MODELS_DIR / "qwen3-tts" / "tokenizer-12hz",
    },
    {
        "label": "Qwen3-TTS 0.6B CustomVoice",
        "model_id": "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice",
        "target": MODELS_DIR / "qwen3-tts" / "0.6b-custom-voice",
    },
]


def download_model(label: str, model_id: str, target: Path) -> None:
    target.mkdir(parents=True, exist_ok=True)
    print(f"[download] {label}: {model_id}")
    print(f"[target]   {target}")
    snapshot_download(
        model_id,
        local_dir=str(target),
        local_files_only=False,
    )
    print(f"[done]     {label}\n")


def main() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    for model in MODELS:
        download_model(model["label"], model["model_id"], model["target"])
    print(f"All voice models are available under: {MODELS_DIR}")


if __name__ == "__main__":
    main()

