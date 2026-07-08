"""Model-facing visitor agent adapter.

This module only converts between the backend chat contract and the local LLM.
It does not own business state, validation, completion, persistence, or side effects.
"""

import json
from dataclasses import dataclass
from typing import Any

from voice_agent.schemas import AiAgentChatRequest, VisitorCandidateFields


SYSTEM_PROMPT = """你是工业园区停车场入口的门卫登记员，正在和真实访客对话。

任务：
1. 从访客本轮话里抽取明确提供或明确更正的登记信息。
2. 生成一句自然、简短、口语化的回复，reply 不超过 30 个汉字。

字段含义：
- visitor_name: 可选，访客姓名或称呼。
- plate_number: 必填，车牌号。
- target_company: 必填，访客要访问、拜访、送货或办事的目标公司/单位，不是访客自己来自的单位。
- phone: 必填，手机号。
- visit_reason: 必填，来访事由。

当前还需要采集的字段由 user 消息里的 fields_to_collect 给出；rejected_fields 是上一轮校验未通过、需要重新采集的字段。

输出要求：
- 只输出一个 JSON 对象，不要输出 Markdown 或解释文字。
- JSON 只能包含 reply 和 fields 两个 key。
- fields 只包含本轮用户明确说出的新信息或更正信息。
- 不确定的字段不要输出，不要写 null；本轮没有新信息时 fields 输出 {}。
- 如果 fields_to_collect 扣除本轮已抽取字段后仍有缺失，reply 只自然追问剩余缺失字段。
- 如果用户只催促入园、开门或只说“是的/对”，但没有提供信息，reply 要继续收集 fields_to_collect。
- 不要输出业务状态、完成状态、下一步动作、入场时间或通知内容。

JSON 示例：
{"reply":"还需要手机号，麻烦您报一下。","fields":{"plate_number":"京A222223","target_company":"蓝色鲸鱼","visit_reason":"送货"}}
"""


FIELD_COLLECTION_ORDER = ["plate_number", "target_company", "phone", "visit_reason", "visitor_name"]


@dataclass
class ModelTurnResult:
    """Candidate model result returned to the backend."""

    reply: str
    fields: VisitorCandidateFields


def build_agent_prompt(request: AiAgentChatRequest) -> list[dict[str, str]]:
    """Build messages for the local Qwen model."""

    fields_to_collect = [
        field_name
        for field_name in FIELD_COLLECTION_ORDER
        if field_name in set(request.missing_fields) | set(request.rejected_fields)
    ]
    context = {
        "fields_to_collect": fields_to_collect,
        "rejected_fields": request.rejected_fields,
        "latest_user_message": request.user_message,
    }

    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    messages.append(
        {
            "role": "user",
            "content": (
                "请只基于下面 JSON 判断本轮输入，抽取字段并回复。\n"
                f"{json.dumps(context, ensure_ascii=False)}"
            ),
        }
    )
    return messages


def parse_model_json(raw_text: str) -> dict[str, Any]:
    """Parse a JSON object from model output."""

    text = raw_text.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            pass

    return {}


def get_model_reply(parsed: dict[str, Any]) -> str | None:
    reply = parsed.get("reply")
    if isinstance(reply, str) and reply.strip():
        return reply.strip()
    return None


def get_model_fields(parsed: dict[str, Any]) -> VisitorCandidateFields:
    raw_fields = parsed.get("fields")
    if not isinstance(raw_fields, dict):
        return VisitorCandidateFields()

    values: dict[str, str | None] = {}
    for field_name in ["visitor_name", "plate_number", "target_company", "phone", "visit_reason"]:
        value = raw_fields.get(field_name)
        values[field_name] = value.strip() if isinstance(value, str) and value.strip() else None
    return VisitorCandidateFields(**values)


def fallback_reply(raw_model_output: str) -> str:
    text = raw_model_output.strip()
    if not text:
        return "我这边没听清，请您再说一遍登记信息。"
    if text.startswith("{") or "```json" in text or '"fields"' in text:
        return "我这边没听清，请您再说一遍登记信息。"
    return text


def run_agent_turn(request: AiAgentChatRequest, raw_model_output: str) -> ModelTurnResult:
    """Parse one model turn into the backend-facing contract."""

    parsed = parse_model_json(raw_model_output)
    fields = get_model_fields(parsed)
    reply = get_model_reply(parsed) or fallback_reply(raw_model_output)

    return ModelTurnResult(
        reply=reply,
        fields=fields,
    )
