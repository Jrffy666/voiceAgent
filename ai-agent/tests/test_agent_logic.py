from voice_agent.agent.visitor_agent import build_agent_prompt, run_agent_turn
from voice_agent.schemas import AiAgentChatRequest, VisitorContextFields


def make_request(message: str = "hello", fields: VisitorContextFields | None = None) -> AiAgentChatRequest:
    return AiAgentChatRequest(
        user_message=message,
        fields=fields or VisitorContextFields(),
        max_new_tokens=384,
    )


def test_prompt_keeps_backend_state_context_without_business_outputs() -> None:
    request = make_request(
        message="plate is HU-A12345",
        fields=VisitorContextFields(phone="13800001234"),
    )
    latest_prompt = build_agent_prompt(request)[-1]["content"]
    system_prompt = build_agent_prompt(request)[0]["content"]

    assert "known_fields_before_this_turn" in latest_prompt
    assert "missing_fields_before_this_turn" in latest_prompt
    assert "rejected_fields_before_this_turn" in latest_prompt
    assert "reply_generation_guidance" in latest_prompt
    assert "只自然追问合并后仍缺失的必填字段" in latest_prompt
    assert "reply" in system_prompt
    assert "fields" in system_prompt
    assert "只追问合并后仍然缺失的必填字段" in system_prompt
    assert "不要像状态机" in system_prompt
    assert "next_action" not in latest_prompt


def test_empty_model_output_is_not_business_complete() -> None:
    result = run_agent_turn(make_request(), raw_model_output="{}")

    assert result.fields.model_dump(exclude_none=True) == {}
    assert "entry_time" not in result.fields.model_dump()
    assert not hasattr(result, "missing_fields")
    assert not hasattr(result, "is_complete")
    assert not hasattr(result, "next_action")


def test_model_fields_are_sparse_candidate_fields_not_validated_fields() -> None:
    raw_model_output = """
    {
      "reply": "received",
      "fields": {
        "visitor_name": "Alex",
        "phone": "123"
      }
    }
    """

    result = run_agent_turn(make_request(), raw_model_output=raw_model_output)

    assert result.reply == "received"
    assert result.fields.visitor_name == "Alex"
    assert result.fields.phone == "123"
    assert result.fields.plate_number is None
    assert result.fields.target_company is None
    assert result.fields.visit_reason is None


def test_ai_agent_no_longer_extracts_fields_from_user_text() -> None:
    result = run_agent_turn(
        make_request("I said phone 13800001234 and plate HU-A12345"),
        raw_model_output='{"reply":"ok","fields":{}}',
    )

    assert result.fields.model_dump(exclude_none=True) == {}


def test_truncated_json_does_not_leak_as_reply() -> None:
    result = run_agent_turn(
        make_request(),
        raw_model_output='{"reply":"ok","fields":{"phone":"13900001234"',
    )

    assert result.reply == "我这边没听清，请您再说一遍登记信息。"
    assert result.fields.model_dump(exclude_none=True) == {}


def main() -> None:
    test_prompt_keeps_backend_state_context_without_business_outputs()
    test_empty_model_output_is_not_business_complete()
    test_model_fields_are_sparse_candidate_fields_not_validated_fields()
    test_ai_agent_no_longer_extracts_fields_from_user_text()
    test_truncated_json_does_not_leak_as_reply()
    print("agent logic tests passed")


if __name__ == "__main__":
    main()

