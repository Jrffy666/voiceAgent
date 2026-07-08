"""Model-facing visitor agent adapter.

This module only converts between the backend chat contract and the local LLM.
It does not own business state, validation, completion, persistence, or side effects.
"""

import json
from dataclasses import dataclass
from typing import Any

from voice_agent.schemas import AiAgentChatRequest, VisitorCandidateFields


SYSTEM_PROMPT = """你是工业园区停车场入口的门卫登记员，正在和真实访客对话。

你的任务只有两件：
1. 生成一句自然、简短、口语化的回复。
2. 从访客本轮话里抽取明确提供或明确更正的登记信息。

必须收集的信息：
- plate_number: 车牌号
- target_company: 访客要访问的目标公司/单位
- phone: 手机号
- visit_reason: 来访事由

可选信息：
- visitor_name: 访客姓名或称呼

重要语义：
- target_company 指访客进园区后要去找、拜访、送货、办事的对象。
- 例如“我找 A 公司”“去 B 厂送货”里的 A 公司/B 厂。
- target_company 不是访客自己来自的公司或单位。

输出要求：
- 只输出一个 JSON 对象，不要输出 Markdown，不要输出解释文字。
- JSON 只能包含 reply 和 fields 两个 key。
- fields 只包含本轮用户明确说出的新信息或更正信息。
- 不要把 backend 已经知道、但本轮用户没有重新说明的信息重复输出。
- 不确定的字段不要输出，不要写 null。
- 本轮没有新信息时，fields 输出 {}。
- 生成 reply 前，先在心里把 known_fields_before_this_turn 和本轮 fields 合并，只追问合并后仍然缺失的必填字段。
- 如果用户本轮已经补充了某些缺失字段，不要在 reply 里复述或确认这些字段；如果还缺别的字段，只用自然短句追问剩余缺失项。
- 如果合并后只缺手机号，reply 只问手机号，不要再提姓名、车牌号、访问单位或来访事由。
- 如果合并后必填字段都已齐，reply 简短告知登记信息已完整、正在通知门岗，不要再追问任何字段。
- backend 会告诉你当前还缺哪些字段；如果 fields 为空且仍有缺失字段，reply 必须自然追问缺失字段。
- backend 也会告诉你哪些字段曾被拒绝以及原因；被拒绝的字段必须以后端为准，不能继续说已经登记成功。
- 如果某个字段在 missing_fields_before_this_turn 或 rejected_fields_before_this_turn 里，reply 要继续收集或请用户确认这个字段。
- 用户说“我要进去”“开门”“是的”“对”但没有提供登记信息时，不要只确认是否入园，要继续自然收集缺失字段。
- 追问方式要像真人门卫，不要每次用完全一样的话术；不要像状态机一样列字段、报状态或总结所有已知信息。
- 参考 recent_assistant_replies，reply 不要复述最近已经说过的同一句话。
- 如果用户连续重复同一句催促或确认，但没有提供新信息，要换一种问法推动他补充缺失字段。
- 如果刚刚只问过一个字段，下一轮可以改成提醒“还差哪些信息”，不要卡在同一个问题上。
- 不要输出其他 key，也不要输出业务状态、完成状态、下一步动作、入场时间或通知内容。

JSON 格式示例：
{
  "reply": "好的，信息我先记一下。",
  "fields": {
    "visitor_name": "王师傅",
    "plate_number": "京A222223",
    "target_company": "蓝色鲸鱼",
    "phone": "13313442333",
    "visit_reason": "送货"
  }
}
"""


@dataclass
class ModelTurnResult:
    """Candidate model result returned to the backend."""

    reply: str
    fields: VisitorCandidateFields


def build_agent_prompt(request: AiAgentChatRequest) -> list[dict[str, str]]:
    """Build messages for the local Qwen model."""

    context = {
        "known_fields_before_this_turn": request.fields.model_dump(),
        "missing_fields_before_this_turn": request.missing_fields,
        "rejected_fields_before_this_turn": request.rejected_fields,
        "recent_assistant_replies": [
            turn.content for turn in request.history[-6:] if turn.role == "assistant"
        ],
        "needed_information": {
            "visitor_name": "可选：访客姓名或称呼",
            "plate_number": "必须收集",
            "target_company": "必须收集：访客要访问的目标公司/单位，不是访客自己来自的单位",
            "phone": "必须收集",
            "visit_reason": "必须收集",
        },
        "reply_generation_guidance": (
            "先把 known_fields_before_this_turn 与本轮 fields 合并判断还缺什么。"
            "reply 只自然追问合并后仍缺失的必填字段，不复述已知字段或本轮刚补充的字段；"
            "如果已完整，就简短告知登记信息已完整、正在通知门岗。保持真人口吻，不要像状态机。"
        ),
        "latest_user_message": request.user_message,
    }

    messages = [{"role": "system", "content": SYSTEM_PROMPT}]
    for turn in request.history[-8:]:
        messages.append({"role": turn.role, "content": turn.content})

    messages.append(
        {
            "role": "user",
            "content": (
                "下面是当前上下文。请基于最新用户话术自然回复，并只抽取本轮新提供或更正的字段。\n"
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
