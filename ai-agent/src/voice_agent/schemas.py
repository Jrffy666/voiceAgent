from pydantic import BaseModel, Field


class VisitorCandidateFields(BaseModel):
    """Candidate fields produced by the model; backend validates before use."""

    visitor_name: str | None = None
    plate_number: str | None = None
    target_company: str | None = None
    phone: str | None = None
    visit_reason: str | None = None


class VisitorContextFields(VisitorCandidateFields):
    """Backend-owned conversation context passed into ai-agent."""

    entry_time: str | None = None


class ChatTurn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str


class AiAgentChatRequest(BaseModel):
    user_message: str
    session_id: str | None = None
    fields: VisitorContextFields = Field(default_factory=VisitorContextFields)
    missing_fields: list[str] = Field(default_factory=list)
    rejected_fields: dict[str, str] = Field(default_factory=dict)
    history: list[ChatTurn] = Field(default_factory=list)
    max_new_tokens: int = Field(default=384, ge=32, le=768)


class AiAgentChatResponse(BaseModel):
    session_id: str
    reply: str
    fields: VisitorCandidateFields
    latency_ms: int
    model_device: str
    model_id: str
    raw_model_output: str | None = None


class HealthResponse(BaseModel):
    status: str
    model_loaded: bool
    model_device: str | None = None
    model_path: str
    model_id: str | None = None


class ModelInfo(BaseModel):
    model_id: str
    path: str
    is_loaded: bool = False


class ModelsResponse(BaseModel):
    current_model_id: str | None
    current_model_device: str | None
    models: list[ModelInfo]


class SwitchModelRequest(BaseModel):
    model_id: str


class SwitchModelResponse(BaseModel):
    status: str
    model_id: str
    model_device: str
    model_path: str
