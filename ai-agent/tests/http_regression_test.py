import json
import urllib.request


CHAT_URL = "http://127.0.0.1:8001/chat"


def post_chat(payload: dict) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        CHAT_URL,
        data=data,
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> None:
    turns = [
        "你好，请你放行",
        "我是张师傅，我是来送货，去蓝色鲸鱼科技，手机号13314875908",
        "车牌号码沪A888888",
    ]

    session_id = None
    fields: dict = {}
    history: list[dict[str, str]] = []
    last_response = None

    for index, message in enumerate(turns, start=1):
        response = post_chat(
            {
                "session_id": session_id,
                "user_message": message,
                "fields": fields,
                "history": history,
                "max_new_tokens": 192,
            }
        )
        print(f"TURN {index}")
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
        last_response = response

    assert last_response is not None
    assert isinstance(last_response["fields"], dict)
    for backend_field in ["missing_fields", "is_complete", "next_action", "field_confidence", "rejected_fields"]:
        assert backend_field not in last_response
    print("http regression test passed")


if __name__ == "__main__":
    main()
