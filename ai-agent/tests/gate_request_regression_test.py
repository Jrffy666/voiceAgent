import json
import urllib.request


BASE_URL = "http://127.0.0.1:8001"


def request_json(path: str, payload: dict | None = None) -> dict:
    if payload is None:
        request = urllib.request.Request(f"{BASE_URL}{path}", method="GET")
    else:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            f"{BASE_URL}{path}",
            data=data,
            headers={"Content-Type": "application/json; charset=utf-8"},
            method="POST",
        )
    with urllib.request.urlopen(request, timeout=180) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> None:
    request_json("/model", {"model_id": "qwen3.5-2b"})

    turns = [
        "你好",
        "开门",
        "车牌号晋B888222 找kb有限 手机号幺三三幺六五九七三八四",
        "我不是都告诉过你了吗",
    ]

    session_id = None
    fields: dict = {}
    history: list[dict[str, str]] = []
    responses = []

    for index, message in enumerate(turns, start=1):
        response = request_json(
            "/chat",
            {
                "session_id": session_id,
                "user_message": message,
                "fields": fields,
                "history": history[-8:],
                "max_new_tokens": 192,
            },
        )
        print(f"TURN {index}: {message}")
        print(
            json.dumps(
                {
                    "reply": response["reply"],
                    "intent": response.get("intent"),
                    "correction_target": response.get("correction_target"),
                    "fields": response["fields"],
                },
                ensure_ascii=False,
                indent=2,
            )
        )

        session_id = response["session_id"]
        fields = response["fields"]
        history.extend(
            [
                {"role": "user", "content": message},
                {"role": "assistant", "content": response["reply"]},
            ]
        )
        responses.append(response)

    third = responses[2]
    assert isinstance(third["fields"], dict)
    for backend_field in ["missing_fields", "is_complete", "next_action", "field_confidence", "rejected_fields"]:
        assert backend_field not in third

    fourth = responses[3]
    assert isinstance(fourth["fields"], dict)
    for backend_field in ["missing_fields", "is_complete", "next_action", "field_confidence", "rejected_fields"]:
        assert backend_field not in fourth
    print("gate request regression test passed")


if __name__ == "__main__":
    main()
