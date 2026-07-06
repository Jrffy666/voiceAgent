# Voice Media

Local ASR/TTS assets for the VoiceAgent project.

## Model Choices

- ASR: FunASR `iic/SenseVoiceSmall`
- VAD: FunASR `iic/speech_fsmn_vad_zh-cn-16k-common-pytorch`
- Punctuation: FunASR `iic/punc_ct-transformer_zh-cn-common-vocab272727-pytorch`
- TTS tokenizer: `Qwen/Qwen3-TTS-Tokenizer-12Hz`
- TTS model: `Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice`

These are downloaded into `voice-media/models/` so runtime services can load them
without relying on a global cache path.

## Download

Use the existing GPU Python environment:

```powershell
& 'C:\Users\20120\anaconda3\envs\torch-gpu\python.exe' -m pip install -r .\voice-media\requirements-download.txt
& 'C:\Users\20120\anaconda3\envs\torch-gpu\python.exe' .\voice-media\scripts\download_models.py
```

## Layout

```text
voice-media/models/
  funasr/
    SenseVoiceSmall/
    fsmn-vad/
    ct-punc/
  qwen3-tts/
    tokenizer-12hz/
    0.6b-custom-voice/
```

## Current Local Download

The expected model directories are:

```text
voice-media/models/funasr/SenseVoiceSmall
voice-media/models/funasr/fsmn-vad
voice-media/models/funasr/ct-punc
voice-media/models/qwen3-tts/tokenizer-12hz
voice-media/models/qwen3-tts/0.6b-custom-voice
```

Runtime note: FunASR can import without ffmpeg and falls back to torchaudio, but
Qwen-TTS expects the SoX command-line tool for audio processing. Install or add
portable `sox` and `ffmpeg` to `PATH` before running the future TTS service.

For this workstation, `sox` and `ffmpeg` are installed in the existing Conda
`torch-gpu` environment:

```text
C:\Users\20120\anaconda3\envs\torch-gpu\Library\bin\sox.exe
C:\Users\20120\anaconda3\envs\torch-gpu\Library\bin\ffmpeg.exe
```

Use `voice-media/scripts/voice_python.cmd` when running voice scripts so that
the environment-local audio tools are available on `PATH`. Set
`VOICE_AGENT_TORCH_GPU_ENV` only if the Conda environment moves:

```powershell
.\voice-media\scripts\voice_python.cmd .\voice-media\scripts\verify_audio_tools.py
```

There is also a PowerShell wrapper if you prefer it:

```powershell
powershell -ExecutionPolicy Bypass -File .\voice-media\scripts\voice_python.ps1 .\voice-media\scripts\verify_audio_tools.py
```
