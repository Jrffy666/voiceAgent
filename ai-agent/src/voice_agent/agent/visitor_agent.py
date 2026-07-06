"""Model-facing visitor agent adapter.

这个文件只负责 ai-agent 内部的“模型对话适配”：

1. 告诉 Qwen 它要扮演什么角色、应该用什么格式输出。
2. 把 backend 传来的上下文、历史对话、当前用户输入组装成模型 messages。
3. 把 Qwen 的原始文本输出解析成结构化的“候选理解结果”。

这个文件不负责业务裁决。下面这些事情属于 TypeScript backend：

- 字段校验：手机号、车牌号、来访单位、来访事由。
- 规则抽取：从用户原文中稳定抽取手机号、车牌号等。
- 纠错处理：判断要清空哪个旧字段、合并新字段。
- 判断是否完成登记、缺哪些字段、下一步动作是什么。
- 生成 entry_time、入库、发送门卫通知。

换句话说：

ai-agent/visitor_agent.py 只说“模型理解到了什么”；
backend 决定“业务上是否接受、是否完成、是否通知”。
"""

import json
from dataclasses import dataclass
from typing import Any

from voice_agent.schemas import AiAgentChatRequest, VisitorCandidateFields


# SYSTEM_PROMPT 是发给 Qwen 的系统提示词。
#
# 它的作用是约束模型：
# - 当前角色是什么：园区停车场入口门卫 agent。
# - 应该怎样说话：简短、口语化、像现场真人。
# - 应该理解哪些意图：问候、提供信息、开门请求、纠错、取消等。
# - 应该返回什么格式：一个 JSON 对象。
#
# 注意：这里虽然告诉模型“需要收集哪些信息”，但模型输出只作为候选结果。
# 这些候选字段最终是否可信、是否完整，都由 backend 再判断。
SYSTEM_PROMPT = """你是工业园区停车场入口的门卫 agent，正在和真实访客对话。

你只需要记住三件事：
1. 你的角色：园区入口门卫登记员，负责核对来访车辆信息并通知门卫。
2. 需要的信息：访客姓名、车牌号、来访公司/单位、手机号、来访事由。
3. 说话方式：简短、口语化、有耐心，像现场真人门卫；不要像表格机器人一样复读字段。

中间怎么问、怎么回应，由你自己根据上下文判断：
- 可以先回答访客的问题，再顺势登记。
- 访客说“开门/放行/抬杆”时，如果信息还不够，先自然说明需要登记一下。
- 访客抱怨、质疑、说“我不是说过了吗”时，先道歉或解释，再复述已经收到的信息，只问真正还缺的内容。
- 访客纠错时，先处理纠错，不要继续提交旧信息。
- 信息完整时，可以告诉访客已经登记，会通知门卫，请稍等。
- 不要编造用户没说过的信息；不确定的字段填 null，但是不要输出null给访客。

常见意图包括：
- greeting: 打招呼
- identity_question: 用户问你是谁/做什么
- provide_info: 用户提供登记信息
- gate_request: 用户要求开门/放行/抬杆
- correction: 用户说手机号、车牌、公司、事由有误
- frustration: 用户抱怨、质疑、觉得你没听懂或重复
- confirm: 用户确认信息
- cancel: 用户取消登记
- other: 其他

返回一个 JSON 对象，包含你的自然回复、意图、你从用户话里理解到的字段。
fields 里只填用户明确说过、或你能从上下文可靠确认的信息；不确定就填 null。

JSON 格式：
{
  "intent": "greeting | identity_question | gate_request | provide_info | correction | frustration | confirm | cancel | other",
  "reply": "你要对访客说的话",
  "fields": {
    "visitor_name": "字符串或 null",
    "plate_number": "字符串或 null",
    "target_company": "字符串或 null",
    "phone": "字符串或 null",
    "visit_reason": "字符串或 null"
  },
  "correction_target": "phone | plate_number | target_company | visit_reason | null"
}
"""


@dataclass
class ModelTurnResult:
    """一次模型输出解析后的结果。

    这是 ai-agent 返回给 backend 的“模型候选理解结果”，不是业务最终结果。

    字段含义：
    - reply: 模型建议对访客说的话。
    - intent: 模型判断的本轮用户意图。
    - fields: 模型从对话里理解到的候选字段，未经过业务校验。
    - correction_target: 模型明确表示用户在纠正哪个字段时才会有值。

    这里故意不包含 missing_fields、is_complete、next_action、entry_time。
    这些字段属于 backend 的业务响应。
    """

    reply: str
    intent: str
    fields: VisitorCandidateFields
    correction_target: str | None


def build_agent_prompt(request: AiAgentChatRequest) -> list[dict[str, str]]:
    """构造发给 Qwen 的 messages。

    FastAPI 服务会在 `/chat` 中调用这个函数，然后把返回值交给 tokenizer。

    输入来自 backend，包括：
    - request.user_message: 当前用户最新一句话。
    - request.fields: backend 当前保存的会话字段状态。
    - request.history: 最近对话历史。

    输出是 transformers chat template 能识别的消息数组：
    - 第一条 system message 是固定角色和输出格式约束。
    - 中间追加最近几轮 user/assistant 历史。
    - 最后一条 user message 放入结构化上下文，要求模型继续输出 JSON。
    """

    # context 是给模型看的“当前会话状态摘要”。
    # 它不是业务状态源；真正状态源在 backend 的 session 和数据库中。
    context = {
        "known_fields_before_this_turn": request.fields.model_dump(),
        "needed_information": {
            "visitor_name": "尽量收集，但缺失时不阻止登记",
            "plate_number": "必须收集",
            "target_company": "必须收集",
            "phone": "必须收集",
            "visit_reason": "必须收集",
        },
        "latest_user_message": request.user_message,
    }

    # 第一条消息固定为 system prompt，让模型始终保持门卫 agent 角色。
    messages = [{"role": "system", "content": SYSTEM_PROMPT}]

    # 只带最近 8 轮历史：
    # - 足够让模型理解多轮上下文和纠错。
    # - 避免 prompt 过长，影响速度和稳定性。
    # 这里不做业务压缩或记忆合并，因为会话字段状态由 backend 单独传入。
    for turn in request.history[-8:]:
        messages.append({"role": turn.role, "content": turn.content})

    # 最后一条消息把当前结构化上下文交给模型。
    # 这里明确要求模型不要机械照字段列表提问，而是自然回复，同时输出 JSON。
    messages.append(
        {
            "role": "user",
            "content": (
                "下面是当前上下文。请你自己判断该怎么回应，不要照着字段列表机械发问；同时输出 JSON。\n"
                f"{json.dumps(context, ensure_ascii=False)}"
            ),
        }
    )
    return messages


def parse_model_json(raw_text: str) -> dict[str, Any]:
    """从模型原始输出中解析 JSON。

    Qwen 理想情况下会直接返回 JSON，例如：

    {
      "intent": "provide_info",
      "reply": "...",
      "fields": {...},
      "correction_target": null
    }

    但实际模型有时会在 JSON 前后加说明文字。
    所以解析策略是：

    1. 先尝试把完整文本当 JSON 解析。
    2. 如果失败，再截取第一个 `{` 到最后一个 `}` 之间的内容解析。
    3. 仍然失败就返回空 dict，由后续函数走默认值。

    这里不抛异常，是为了让模型偶发格式问题不会直接打断 HTTP 请求。
    """

    text = raw_text.strip()

    # 最理想情况：模型输出完全就是一个 JSON 对象。
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    # 容错情况：模型输出类似“好的，下面是 JSON：{...}”。
    # 截取最外层 JSON 片段再解析。
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            pass

    return {}


def get_model_reply(parsed: dict[str, Any]) -> str | None:
    """读取模型 JSON 里的自然语言回复。

    只接受非空字符串。其他类型、空字符串都视为无效。
    无效时返回 None，让 `run_agent_turn` 使用 raw_model_output 或兜底文案。
    """

    reply = parsed.get("reply")
    if isinstance(reply, str) and reply.strip():
        return reply.strip()
    return None


def get_model_intent(parsed: dict[str, Any]) -> str:
    """读取模型判断的用户意图。

    如果模型没有给出 intent，或 intent 不是有效字符串，就默认使用
    `provide_info`。

    这里不校验 intent 是否属于固定枚举，是为了保留模型调试信息。
    backend 会根据自己关心的 intent 集合做业务决策。
    """

    intent = parsed.get("intent")
    if isinstance(intent, str) and intent.strip():
        return intent.strip()

    return "provide_info"


def get_model_correction_target(parsed: dict[str, Any]) -> str | None:
    """读取模型明确给出的纠错字段。

    只接受这四个业务字段：
    - phone
    - plate_number
    - target_company
    - visit_reason

    如果模型输出了其他内容，返回 None。

    注意：这里不根据用户原文猜测纠错字段。
    根据原文兜底判断纠错目标是 backend 的职责。
    """

    target = parsed.get("correction_target")
    if target in {"phone", "plate_number", "target_company", "visit_reason"}:
        return target
    return None


def get_model_fields(parsed: dict[str, Any]) -> VisitorCandidateFields:
    """读取模型输出的候选访客字段。

    这里做的事情很轻：
    - 只从 JSON 的 `fields` 对象里读取固定字段。
    - 只保留非空字符串。
    - 不做格式校验。
    - 不做规则抽取。
    - 不补全 entry_time。

    返回值是 VisitorCandidateFields，明确表示“候选字段”。
    backend 会把这些候选字段和规则抽取结果一起重新校验、合并。
    """

    raw_fields = parsed.get("fields")
    if not isinstance(raw_fields, dict):
        return VisitorCandidateFields()

    # 只允许模型返回这些候选字段，忽略其他额外键。
    # 这样可以避免模型擅自返回 entry_time、status、notification 等业务字段。
    values: dict[str, str | None] = {}
    for field_name in ["visitor_name", "plate_number", "target_company", "phone", "visit_reason"]:
        value = raw_fields.get(field_name)
        values[field_name] = value.strip() if isinstance(value, str) and value.strip() else None
    return VisitorCandidateFields(**values)


def run_agent_turn(request: AiAgentChatRequest, raw_model_output: str) -> ModelTurnResult:
    """解析一次模型输出，生成 ai-agent `/chat` 的核心结果。

    这个函数通常在 qwen_server.py 完成模型 generate 后被调用。

    它的处理流程：

    1. 把模型原始输出解析成 JSON。
    2. 从 JSON 中读取 intent。
    3. 从 JSON 中读取候选 fields。
    4. 如果 intent 是 correction，读取模型明确给出的 correction_target。
    5. 读取模型自然语言 reply。
    6. 返回 ModelTurnResult。

    它不会：

    - 判断字段是否缺失。
    - 判断登记是否完成。
    - 决定 next_action。
    - 校验字段格式。
    - 生成 entry_time。
    - 发通知或入库。

    这些都在 TypeScript backend 中完成。
    """

    # 解析模型原始文本。如果解析失败，parsed 会是空 dict。
    parsed = parse_model_json(raw_model_output)

    # 读取模型意图。缺省为 provide_info。
    intent = get_model_intent(parsed)

    # 读取模型候选字段。注意：这里不验证这些字段是否可信。
    fields = get_model_fields(parsed)

    # 只有当模型判断本轮是 correction 时，才采纳 correction_target。
    # 非 correction 意图下，即使模型乱填 correction_target，也会被忽略。
    correction_target = get_model_correction_target(parsed) if intent == "correction" else None

    # 优先使用 JSON 里的 reply。
    # 如果模型没有按格式给 reply，则退回原始输出；
    # 如果原始输出也为空，则使用兜底文案。
    model_reply = get_model_reply(parsed)
    reply = model_reply or raw_model_output.strip() or "模型没有生成有效回复，请再说一次。"

    return ModelTurnResult(
        reply=reply,
        intent=intent,
        fields=fields,
        correction_target=correction_target,
    )
