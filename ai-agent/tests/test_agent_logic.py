from voice_agent.agent.visitor_agent import build_agent_prompt, run_agent_turn
from voice_agent.schemas import AiAgentChatRequest, VisitorContextFields


def make_request(message: str = "hello", fields: VisitorContextFields | None = None) -> AiAgentChatRequest:
    return AiAgentChatRequest(
        user_message=message,
        fields=fields or VisitorContextFields(),
        max_new_tokens=192,
    )


def test_prompt_keeps_backend_state_context_without_business_outputs() -> None:
    request = make_request(
        message="plate is HU-A12345",
        fields=VisitorContextFields(phone="13800001234"),
    )
    latest_prompt = build_agent_prompt(request)[-1]["content"]
    assert "known_fields_before_this_turn" in latest_prompt
    assert "missing_fields" not in latest_prompt


def test_empty_model_output_is_not_business_complete() -> None:
    result = run_agent_turn(make_request(), raw_model_output="{}")

    assert result.intent == "provide_info"
    assert result.fields.model_dump(exclude_none=True) == {}
    assert result.correction_target is None
    assert "entry_time" not in result.fields.model_dump()
    assert not hasattr(result, "missing_fields")
    assert not hasattr(result, "is_complete")
    assert not hasattr(result, "next_action")


def test_model_fields_are_candidate_fields_not_validated_fields() -> None:
    raw_model_output = """
    {
      "intent": "provide_info",
      "reply": "received",
      "fields": {
        "visitor_name": "Alex",
        "plate_number": "not-a-real-plate",
        "target_company": "x",
        "phone": "123",
        "visit_reason": "a very long free-form reason"
      },
      "correction_target": null
    }
    """

    result = run_agent_turn(make_request(), raw_model_output=raw_model_output)

    assert result.reply == "received"
    assert result.intent == "provide_info"
    assert result.fields.visitor_name == "Alex"
    assert result.fields.plate_number == "not-a-real-plate"
    assert result.fields.target_company == "x"
    assert result.fields.phone == "123"
    assert result.fields.visit_reason == "a very long free-form reason"


def test_ai_agent_no_longer_extracts_fields_from_user_text() -> None:
    result = run_agent_turn(
        make_request("I said phone 13800001234 and plate HU-A12345"),
        raw_model_output='{"intent":"provide_info","reply":"ok","fields":{},"correction_target":null}',
    )

    assert result.fields.model_dump(exclude_none=True) == {}


def test_correction_target_is_model_output_only() -> None:
    result = run_agent_turn(
        make_request("phone should be 13900001234"),
        raw_model_output='{"intent":"correction","reply":"ok","fields":{"phone":"13900001234"},"correction_target":"phone"}',
    )

    assert result.intent == "correction"
    assert result.correction_target == "phone"
    assert result.fields.phone == "13900001234"


def test_correction_target_is_ignored_for_non_correction_intent() -> None:
    result = run_agent_turn(
        make_request(),
        raw_model_output='{"intent":"provide_info","reply":"ok","fields":{"phone":"13900001234"},"correction_target":"phone"}',
    )

    assert result.intent == "provide_info"
    assert result.correction_target is None
    assert result.fields.phone == "13900001234"


def main() -> None:
    test_prompt_keeps_backend_state_context_without_business_outputs()
    test_empty_model_output_is_not_business_complete()
    test_model_fields_are_candidate_fields_not_validated_fields()
    test_ai_agent_no_longer_extracts_fields_from_user_text()
    test_correction_target_is_model_output_only()
    test_correction_target_is_ignored_for_non_correction_intent()
    print("agent logic tests passed")


if __name__ == "__main__":
    main()
