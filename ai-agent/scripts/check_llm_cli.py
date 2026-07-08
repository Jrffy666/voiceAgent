from __future__ import annotations

import argparse
import json
import urllib.error
import urllib.request


DEFAULT_AGENT_URL = "http://127.0.0.1:8001"
DEFAULT_MAX_NEW_TOKENS = 192


class CliError(Exception):
    pass


def request_json(
    base_url: str,
    path: str,
    method: str = "GET",
    body: dict | None = None,
    timeout: int = 180,
) -> dict:
    url = f"{base_url.rstrip('/')}{path}"
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"

    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise CliError(f"HTTP {error.code} {url}: {detail}") from error
    except urllib.error.URLError as error:
        raise CliError(f"Request failed {url}: {error.reason}") from error


def list_models(agent_url: str) -> list[str]:
    body = request_json(agent_url, "/models")
    return [item["model_id"] for item in body.get("models", []) if item.get("model_id")]


def switch_model(agent_url: str, model_id: str) -> None:
    request_json(agent_url, "/model", method="POST", body={"model_id": model_id}, timeout=300)


def chat(agent_url: str, message: str, session_id: str | None, max_new_tokens: int) -> dict:
    payload: dict[str, object] = {"user_message": message, "max_new_tokens": max_new_tokens}
    if session_id is not None:
        payload["session_id"] = session_id
    return request_json(agent_url, "/chat", method="POST", body=payload, timeout=300)


def main() -> int:
    parser = argparse.ArgumentParser(description="Simple local LLM smoke check CLI.")
    parser.add_argument("--agent-url", default=DEFAULT_AGENT_URL)
    parser.add_argument("--model", default="", help="Use this model first (qwen3.5-0.8b/2b/4b).")
    parser.add_argument("--max-new-tokens", type=int, default=DEFAULT_MAX_NEW_TOKENS)
    args = parser.parse_args()

    models = list_models(args.agent_url)
    if not models:
        print("no model found from /models")
        return 1

    current_model = args.model or models[0]
    if current_model not in models:
        print(f"model '{current_model}' not available. models: {', '.join(models)}")
        return 1

    switch_model(args.agent_url, current_model)
    print(f"use model: {current_model}")
    print("input message to chat; /model <id> switch; /exit quit")

    session_id = None
    while True:
        try:
            message = input("you> ").strip()
        except (KeyboardInterrupt, EOFError):
            print()
            return 0

        if not message:
            continue
        if message in {"/exit", "/quit"}:
            return 0
        if message.startswith("/model "):
            model_id = message.split(maxsplit=1)[1].strip()
            if model_id not in models:
                print(f"unknown model. models: {', '.join(models)}")
                continue
            switch_model(args.agent_url, model_id)
            current_model = model_id
            session_id = None
            print(f"switched to {current_model}")
            continue

        response = chat(args.agent_url, message, session_id, args.max_new_tokens)
        session_id = response.get("session_id")
        print(f"model: {response.get('model_id', current_model)}")
        print(f"reply: {response.get('reply')}")
        print(f"latency: {response.get('latency_ms')} ms")


if __name__ == "__main__":
    raise SystemExit(main())

