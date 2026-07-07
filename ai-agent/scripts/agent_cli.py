from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any


DEFAULT_BACKEND_URL = "http://127.0.0.1:3000"
DEFAULT_AGENT_URL = "http://127.0.0.1:8001"


class CliError(Exception):
    pass


@dataclass
class CliState:
    session_id: str | None = None


def request_json(base_url: str, path: str, method: str = "GET", body: dict[str, Any] | None = None, timeout: int = 180) -> Any:
    url = f"{base_url.rstrip('/')}{path}"
    data = None
    headers = {
        "Accept": "application/json",
    }
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"

    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")
        raise CliError(f"HTTP {error.code} {url}: {detail}") from error
    except urllib.error.URLError as error:
        raise CliError(f"Request failed {url}: {error.reason}") from error
    except TimeoutError as error:
        raise CliError(f"Request timed out {url}") from error


def print_help() -> None:
    print(
        "\n".join(
            [
                "Commands:",
                "  /help                 Show this help",
                "  /exit                 Exit",
                "  /new                  Start a new backend session",
                "  /session              Show current session id",
                "  /models               List models",
                "  /model                List models",
                "  /model current        Show current loaded model",
                "  /model <model_id>     Switch model",
                "",
                "Any other input is sent as a chat message.",
            ]
        )
    )


def format_models(body: dict[str, Any]) -> str:
    lines = [
        f"Current model: {body.get('current_model_id') or 'none'}",
        f"Device: {body.get('current_model_device') or 'unknown'}",
        "Available models:",
    ]
    models = body.get("models") or []
    for model in models:
        marker = "*" if model.get("is_loaded") else "-"
        lines.append(f"  {marker} {model.get('model_id')}")
    if not models:
        lines.append("  - none")
    return "\n".join(lines)


def format_chat_response(body: dict[str, Any], direct_agent: bool) -> str:
    if direct_agent:
        fields = body.get("fields") or {}
        return "\n".join(
            [
                f"assistant: {body.get('reply') or ''}",
                f"fields: {json.dumps(fields, ensure_ascii=False)}",
                f"model: {body.get('model_id') or '-'} ({body.get('model_device') or '-'})",
                f"latency: {body.get('latency_ms') or 0} ms",
            ]
        )

    fields = body.get("fields") or {}
    missing = body.get("missing_fields") or []
    lines = [
        f"assistant: {body.get('reply') or ''}",
        f"session: {body.get('session_id') or '-'}",
        f"status: {body.get('session_status') or '-'} complete={body.get('is_complete')}",
        f"fields: {json.dumps(fields, ensure_ascii=False)}",
        f"missing: {json.dumps(missing, ensure_ascii=False)}",
        f"model: {body.get('model_id') or '-'} ({body.get('model_device') or '-'})",
        f"latency: {body.get('latency_ms') or 0} ms",
    ]
    notification = body.get("notification")
    if notification:
        lines.append(f"notification: {notification.get('status')} via {notification.get('channel')}")
    return "\n".join(lines)


def handle_model_command(command: str, base_url: str, direct_agent: bool) -> None:
    parts = command.split()
    api_prefix = "" if direct_agent else "/api"
    if len(parts) == 1 or parts[1].lower() == "list":
        body = request_json(base_url, f"{api_prefix}/models", timeout=30)
        print(format_models(body))
        return

    if parts[1].lower() == "current":
        body = request_json(base_url, f"{api_prefix}/model", timeout=30)
        print(json.dumps(body, ensure_ascii=False, indent=2))
        return

    model_id = " ".join(parts[1:]).strip()
    body = request_json(base_url, f"{api_prefix}/model", method="POST", body={"model_id": model_id}, timeout=300)
    print(json.dumps(body, ensure_ascii=False, indent=2))


def send_chat(message: str, state: CliState, base_url: str, direct_agent: bool, max_new_tokens: int) -> None:
    if direct_agent:
        payload: dict[str, Any] = {
            "user_message": message,
            "max_new_tokens": max_new_tokens,
        }
        if state.session_id:
            payload["session_id"] = state.session_id
        body = request_json(base_url, "/chat", method="POST", body=payload, timeout=300)
    else:
        payload = {
            "user_message": message,
            "max_new_tokens": max_new_tokens,
            "include_speech": False,
        }
        if state.session_id:
            payload["session_id"] = state.session_id
        body = request_json(base_url, "/api/chat", method="POST", body=payload, timeout=300)

    state.session_id = body.get("session_id") or state.session_id
    print(format_chat_response(body, direct_agent=direct_agent))


def main() -> int:
    parser = argparse.ArgumentParser(description="Terminal chat client for VoiceAgent model testing.")
    parser.add_argument("--backend-url", default=DEFAULT_BACKEND_URL, help="Backend base URL.")
    parser.add_argument("--agent-url", default=DEFAULT_AGENT_URL, help="ai-agent base URL, used with --direct-agent.")
    parser.add_argument("--direct-agent", action="store_true", help="Call ai-agent directly instead of backend.")
    parser.add_argument("--max-new-tokens", type=int, default=128, help="Generation token limit.")
    args = parser.parse_args()

    base_url = args.agent_url if args.direct_agent else args.backend_url
    state = CliState()

    print("VoiceAgent CLI")
    print(f"Target: {'ai-agent' if args.direct_agent else 'backend'} {base_url}")
    print("Type /help for commands, /exit to quit.")

    while True:
        try:
            message = input("\nvoice-agent> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return 0

        if not message:
            continue

        lowered = message.lower()
        try:
            if lowered in {"/exit", "/quit"}:
                return 0
            if lowered == "/help":
                print_help()
            elif lowered == "/new":
                state.session_id = None
                print("Started a new session.")
            elif lowered == "/session":
                print(state.session_id or "No active session.")
            elif lowered == "/models" or lowered.startswith("/model"):
                handle_model_command(message, base_url, direct_agent=args.direct_agent)
            else:
                send_chat(message, state, base_url, direct_agent=args.direct_agent, max_new_tokens=args.max_new_tokens)
        except CliError as error:
            print(f"error: {error}", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())

