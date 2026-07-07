from __future__ import annotations

from fastapi.testclient import TestClient

from tts_server import app


def main() -> int:
    text = "\u60a8\u597d\uff0c\u8bf7\u95ee\u8f66\u724c\u53f7\u591a\u5c11\uff0c\u4eca\u5929\u627e\u54ea\u5bb6\u516c\u53f8\uff1f"
    with TestClient(app) as client:
        health = client.get("/health")
        health.raise_for_status()
        print(f"health={health.json()}")

        response = client.post(
            "/tts",
            json={
                "text": text,
                "speaker": "Vivian",
            },
        )
        response.raise_for_status()
        body = response.json()
        print(
            "tts="
            f"speaker={body['speaker']} "
            f"cached={body['cached']} "
            f"latency_ms={body['latency_ms']} "
            f"duration_sec={body['duration_sec']} "
            f"audio_url={body['audio_url']} "
            f"audio_path={body['audio_path']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
