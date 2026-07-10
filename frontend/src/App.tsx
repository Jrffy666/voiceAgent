import {
  Bell,
  AudioLines,
  Bot,
  Building2,
  CheckCircle2,
  CircleAlert,
  Database,
  FileText,
  Loader2,
  MessageSquareText,
  Mic,
  MicOff,
  Phone,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  SendHorizontal,
  ShieldCheck,
  Square,
  Table2,
  UserRound,
  Volume2,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getGreeting,
  getHealth,
  getNotifications,
  getRegistrations,
  getSessionDetail,
  getSessions,
  listAgentModels,
  sendAgentMessage,
  switchAgentModel,
} from "./api";
import { filterRegistrations, hasSearch } from "./search";
import { sampleNotifications, sampleRegistrations, sampleSessions } from "./sampleData";
import type {
  AgentChatResponse,
  AgentModelsResponse,
  BackendHealth,
  GuardNotification,
  HealthState,
  RegistrationSearch,
  SessionDetail,
  SwitchModelResponse,
  VisitorFields,
  VisitorRegistration,
  VisitorSession,
} from "./types";

const demoDataEnabled = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_DATA === "true";
const dashboardPollIntervalMs = 15_000;

const emptySearch: RegistrationSearch = {
  plateNumber: "",
  phone: "",
};

type PageKey = "records" | "agent" | "voice";

const navItems = [
  { label: "Records", icon: Table2, page: "records" as const },
  { label: "Agent", icon: Bot, page: "agent" as const },
  { label: "Voice", icon: AudioLines, page: "voice" as const },
];

function healthState(health: BackendHealth | null, offline: boolean): HealthState {
  if (offline) {
    return "offline";
  }
  if (!health?.status) {
    return "unknown";
  }
  return health.status;
}

function dependencyState(value: boolean | undefined, offline: boolean): HealthState {
  if (offline) {
    return "offline";
  }
  if (value === true) {
    return "ok";
  }
  if (value === false) {
    return "not_ready";
  }
  return "unknown";
}

type DisplayHealthState = HealthState | "disabled";

function statusLabel(state: DisplayHealthState): string {
  switch (state) {
    case "ok":
      return "在线";
    case "not_ready":
      return "未就绪";
    case "offline":
      return "离线";
    case "disabled":
      return "未启用";
    default:
      return "未知";
  }
}

function notificationLabel(status: string | undefined): string {
  switch (status) {
    case "sent":
      return "已发送";
    case "pending":
      return "待发送";
    case "failed":
      return "失败";
    default:
      return "无记录";
  }
}

function sessionLabel(status: string): string {
  switch (status) {
    case "collecting":
      return "采集中";
    case "completed":
      return "已完成";
    case "cancelled":
      return "已取消";
    case "failed":
      return "失败";
    default:
      return status;
  }
}

function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 8)}...${value.slice(-4)}` : value;
}

function buildNotificationMap(notifications: GuardNotification[]): Map<string, GuardNotification> {
  return new Map(notifications.map((notification) => [notification.registration_id, notification]));
}

function Sidebar({
  activePage,
  onSelectPage,
}: {
  activePage: PageKey;
  onSelectPage: (page: PageKey) => void;
}) {
  return (
    <aside className="sidebar" aria-label="Primary">
      <div className="brand">
        <div className="brandMark">
          <ShieldCheck size={20} />
        </div>
        <div>
          <div className="brandName">VoiceAgent</div>
          <div className="brandMeta">Guard Console</div>
        </div>
      </div>

      <nav className="navList" aria-label="Sections">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = item.page === activePage;
          return (
            <button
              className={active ? "navItem active" : "navItem"}
              key={item.label}
              type="button"
              onClick={() => onSelectPage(item.page)}
            >
              <Icon size={17} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

    </aside>
  );
}

function StatusPill({ label, state, meta }: { label: string; state: DisplayHealthState; meta?: string }) {
  return (
    <div className={`statusPill ${state}`}>
      <span className="statusDot" />
      <span className="statusText">{label}</span>
      <span className="statusValue">{statusLabel(state)}</span>
      {meta ? <span className="statusMeta">{meta}</span> : null}
    </div>
  );
}

function TopBar({
  health,
  offline,
  loading,
  onRefresh,
  title,
  subtitle,
}: {
  health: BackendHealth | null;
  offline: boolean;
  loading: boolean;
  onRefresh: () => void;
  title: string;
  subtitle: string;
}) {
  const backend = healthState(health, offline);
  const database = dependencyState(health?.dependencies?.database?.ok, offline);
  const aiAgent: DisplayHealthState =
    !offline && health?.dependencies?.ai_agent?.status === "disabled"
      ? "disabled"
      : dependencyState(health?.dependencies?.ai_agent?.ok, offline);

  return (
    <header className="topbar">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="topbarActions">
        <StatusPill label="Backend" state={backend} />
        <StatusPill label="Database" state={database} meta={health?.dependencies?.database?.timezone} />
        <StatusPill label="AI Agent" state={aiAgent} meta={health?.dependencies?.ai_agent?.model_device ?? undefined} />
        <button className="iconButton" type="button" onClick={onRefresh} aria-label="刷新数据">
          {loading ? <Loader2 className="spin" size={18} /> : <RefreshCw size={18} />}
        </button>
      </div>
    </header>
  );
}

function SearchPanel({
  search,
  loading,
  resultCount,
  onSearchChange,
  onSubmit,
  onReset,
}: {
  search: RegistrationSearch;
  loading: boolean;
  resultCount: number;
  onSearchChange: (nextSearch: RegistrationSearch) => void;
  onSubmit: () => void;
  onReset: () => void;
}) {
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <section className="panel searchPanel" aria-labelledby="search-title">
      <div className="panelHeading">
        <div>
          <h2 id="search-title">记录查询</h2>
          <p>车牌与手机号</p>
        </div>
        <div className="resultCount">{resultCount} 条</div>
      </div>

      <form className="searchForm" onSubmit={handleSubmit}>
        <label className="fieldLabel">
          <span>车牌号</span>
          <div className="inputWrap">
            <Building2 size={17} />
            <input
              autoComplete="off"
              placeholder="沪A12345"
              value={search.plateNumber}
              onChange={(event) => onSearchChange({ ...search, plateNumber: event.target.value })}
            />
          </div>
        </label>

        <label className="fieldLabel">
          <span>手机号</span>
          <div className="inputWrap">
            <Phone size={17} />
            <input
              autoComplete="off"
              inputMode="numeric"
              placeholder="13800001234"
              value={search.phone}
              onChange={(event) => onSearchChange({ ...search, phone: event.target.value })}
            />
          </div>
        </label>

        <div className="searchActions">
          <button className="primaryButton" type="submit" disabled={loading}>
            {loading ? <Loader2 className="spin" size={17} /> : <Search size={17} />}
            查询
          </button>
          <button className="ghostButton" type="button" onClick={onReset} disabled={loading || !hasSearch(search)}>
            <X size={17} />
            清空
          </button>
        </div>
      </form>
    </section>
  );
}

function SummaryStrip({
  registrations,
  sessions,
  notifications,
}: {
  registrations: VisitorRegistration[];
  sessions: VisitorSession[];
  notifications: GuardNotification[];
}) {
  const visibleRegistrationIds = new Set(registrations.map((registration) => registration.registration_id));
  const visibleNotifications = notifications.filter((notification) => visibleRegistrationIds.has(notification.registration_id));
  const activeSessions = sessions.filter((session) => session.status === "collecting").length;
  const sentNotifications = visibleNotifications.filter((notification) => notification.status === "sent").length;
  const failedNotifications = visibleNotifications.filter((notification) => notification.status === "failed").length;

  return (
    <section className="summaryStrip" aria-label="Summary">
      <div className="summaryItem">
        <FileText size={18} />
        <span>登记</span>
        <strong>{registrations.length}</strong>
      </div>
      <div className="summaryItem">
        <MessageSquareText size={18} />
        <span>会话中</span>
        <strong>{activeSessions}</strong>
      </div>
      <div className="summaryItem">
        <Bell size={18} />
        <span>已通知</span>
        <strong>{sentNotifications}</strong>
      </div>
      <div className="summaryItem warning">
        <CircleAlert size={18} />
        <span>通知失败</span>
        <strong>{failedNotifications}</strong>
      </div>
    </section>
  );
}

function RecordsTable({
  registrations,
  notificationMap,
  selectedId,
  loading,
  onSelect,
}: {
  registrations: VisitorRegistration[];
  notificationMap: Map<string, GuardNotification>;
  selectedId: string | null;
  loading: boolean;
  onSelect: (registration: VisitorRegistration) => void;
}) {
  return (
    <section className="panel tablePanel" aria-labelledby="records-title">
      <div className="panelHeading compact">
        <div>
          <h2 id="records-title">访问记录</h2>
          <p>最近完成的车辆登记</p>
        </div>
        {loading ? <Loader2 className="spin mutedIcon" size={18} /> : null}
      </div>

      <div className="tableScroller">
        <table>
          <thead>
            <tr>
              <th>车牌</th>
              <th>手机号</th>
              <th>访问单位</th>
              <th>事由</th>
              <th>入场时间</th>
              <th>通知</th>
            </tr>
          </thead>
          <tbody>
            {registrations.map((registration) => {
              const notification = notificationMap.get(registration.registration_id);
              return (
                <tr
                  className={selectedId === registration.registration_id ? "selected" : ""}
                  key={registration.registration_id}
                  onClick={() => onSelect(registration)}
                >
                  <td className="plateCell">{registration.plate_number}</td>
                  <td>{registration.phone}</td>
                  <td>{registration.target_company}</td>
                  <td>{registration.visit_reason}</td>
                  <td className="timeCell">{registration.entry_time}</td>
                  <td>
                    <span className={`statusBadge ${notification?.status ?? "none"}`}>
                      {notificationLabel(notification?.status)}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {registrations.length === 0 ? (
        <div className="emptyState">
          <Search size={20} />
          <span>没有匹配记录</span>
        </div>
      ) : null}
    </section>
  );
}

function DetailField({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="detailField">
      <span>{label}</span>
      <strong>{value || "-"}</strong>
    </div>
  );
}

function RecordDetail({
  registration,
  notification,
  detail,
  loading,
}: {
  registration: VisitorRegistration | null;
  notification: GuardNotification | null;
  detail: SessionDetail | null;
  loading: boolean;
}) {
  if (!registration) {
    return (
      <section className="panel detailPanel emptyDetail" aria-label="Record detail">
        <FileText size={22} />
        <span>选择一条访问记录</span>
      </section>
    );
  }

  const session = detail?.session;
  const latestNotification = detail?.notifications[0] ?? notification;

  return (
    <section className="panel detailPanel" aria-labelledby="detail-title">
      <div className="panelHeading">
        <div>
          <h2 id="detail-title">记录详情</h2>
          <p>{shortId(registration.registration_id)}</p>
        </div>
        <span className={`statusBadge ${latestNotification?.status ?? "none"}`}>
          {notificationLabel(latestNotification?.status)}
        </span>
      </div>

      <div className="plateHero">
        <div>
          <span>车牌号</span>
          <strong>{registration.plate_number}</strong>
        </div>
        <CheckCircle2 size={24} />
      </div>

      <div className="detailGrid">
        <DetailField label="手机号" value={registration.phone} />
        <DetailField label="访问单位" value={registration.target_company} />
        <DetailField label="访问事由" value={registration.visit_reason} />
        <DetailField label="入场时间" value={registration.entry_time} />
        <DetailField label="访客姓名" value={registration.visitor_name} />
        <DetailField label="会话状态" value={sessionLabel(session?.status ?? registration.status)} />
      </div>

      <div className="sessionLine">
        <Database size={16} />
        <span>{registration.session_id}</span>
        {loading ? <Loader2 className="spin" size={15} /> : null}
      </div>

      <div className="messageBox">
        <div className="messageTitle">门卫通知</div>
        <pre>{latestNotification?.message ?? "暂无通知记录"}</pre>
      </div>
    </section>
  );
}

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
};

const fieldLabels: Record<keyof VisitorFields, string> = {
  visitor_name: "访客姓名",
  plate_number: "车牌号",
  target_company: "访问单位",
  phone: "手机号",
  visit_reason: "访问事由",
  entry_time: "入场时间",
};

const fieldOrder: (keyof VisitorFields)[] = [
  "visitor_name",
  "plate_number",
  "target_company",
  "phone",
  "visit_reason",
  "entry_time",
];

function createMessage(role: ChatMessage["role"], content: string): ChatMessage {
  return {
    id: `${role}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    role,
    content,
  };
}

const fallbackChatGreeting = "您好，请说明您的姓名、车牌号、手机号、访问单位和来访事由。";
const fallbackVoiceGreeting = "您好，请直接说您的车牌号、手机号、访问单位和来访事由。";

async function loadGreetingText(mode: "chat" | "voice", fallback: string): Promise<string> {
  try {
    const response = await getGreeting(mode);
    return response.greeting.trim() || fallback;
  } catch {
    return fallback;
  }
}

type ModelCommand =
  | { kind: "help" }
  | { kind: "list" }
  | { kind: "current" }
  | { kind: "switch"; modelId: string };

type ModelStatus = {
  modelId: string | null;
  device: string | null;
};

function parseModelCommand(input: string): ModelCommand | null {
  const trimmed = input.trim();
  if (!trimmed.toLowerCase().startsWith("/model")) {
    return null;
  }

  const parts = trimmed.split(/\s+/);
  if (parts[0].toLowerCase() !== "/model") {
    return null;
  }

  const action = parts[1]?.toLowerCase();
  if (!action || action === "list") {
    return { kind: "list" };
  }
  if (action === "current") {
    return { kind: "current" };
  }
  if (action === "help") {
    return { kind: "help" };
  }

  return {
    kind: "switch",
    modelId: parts.slice(1).join(" "),
  };
}

function formatModelHelp(): string {
  return [
    "Model commands:",
    "/model or /model list - list available models",
    "/model current - show the loaded model",
    "/model <model_id> - switch model, for example /model qwen3.5-2b",
  ].join("\n");
}

function formatModelsResponse(response: AgentModelsResponse): string {
  const lines = response.models.map((model) => {
    const marker = model.is_loaded ? "*" : "-";
    return `${marker} ${model.model_id}`;
  });
  return [
    `Current model: ${response.current_model_id ?? "none"}`,
    `Device: ${response.current_model_device ?? "unknown"}`,
    "Available models:",
    ...(lines.length > 0 ? lines : ["- none"]),
  ].join("\n");
}

function formatSwitchModelResponse(response: SwitchModelResponse): string {
  return [
    `Model switch ${response.status}.`,
    `Current model: ${response.model_id}`,
    `Device: ${response.model_device}`,
  ].join("\n");
}

async function executeModelCommand(command: ModelCommand): Promise<{ reply: string; status?: ModelStatus }> {
  if (command.kind === "help") {
    return { reply: formatModelHelp() };
  }

  if (command.kind === "list" || command.kind === "current") {
    const response = await listAgentModels();
    return {
      reply: formatModelsResponse(response),
      status: {
        modelId: response.current_model_id,
        device: response.current_model_device,
      },
    };
  }

  const response = await switchAgentModel(command.modelId);
  return {
    reply: formatSwitchModelResponse(response),
    status: {
      modelId: response.model_id,
      device: response.model_device,
    },
  };
}

function AgentChatPage({ onOpenRecords }: { onOpenRecords: (search: RegistrationSearch) => void }) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [lastResult, setLastResult] = useState<AgentChatResponse | null>(null);
  const [modelStatus, setModelStatus] = useState<ModelStatus>({ modelId: null, device: null });
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const completed = lastResult?.is_complete || lastResult?.session_status === "completed";
  const draftModelCommand = parseModelCommand(draft);
  const canSend = draft.trim().length > 0 && !sending && (!completed || Boolean(draftModelCommand));
  const missingFields = new Set(lastResult?.missing_fields ?? []);
  const fields = lastResult?.fields ?? {};

  useEffect(() => {
    let cancelled = false;
    void loadGreetingText("chat", fallbackChatGreeting).then((greeting) => {
      if (cancelled) {
        return;
      }
      setMessages((current) =>
        current.length === 0
          ? [createMessage("assistant", greeting)]
          : current,
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function runModelCommand(command: ModelCommand): Promise<string> {
    const result = await executeModelCommand(command);
    if (result.status) {
      setModelStatus(result.status);
    }
    return result.reply;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const userMessage = draft.trim();
    const modelCommand = parseModelCommand(userMessage);
    if (!userMessage || sending || (completed && !modelCommand)) {
      return;
    }

    setDraft("");
    setSending(true);
    setChatError(null);
    setMessages((current) => [...current, createMessage("user", userMessage)]);

    try {
      if (modelCommand) {
        const reply = await runModelCommand(modelCommand);
        setMessages((current) => [...current, createMessage("assistant", reply)]);
        return;
      }

      const result = await sendAgentMessage({
        sessionId,
        userMessage,
        maxNewTokens: 192,
      });
      setSessionId(result.session_id);
      setLastResult(result);
      setMessages((current) => [...current, createMessage("assistant", result.reply)]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "对话请求失败";
      setChatError(message);
      setMessages((current) => [...current, createMessage("assistant", `发送失败：${message}`)]);
    } finally {
      setSending(false);
    }
  }

  function handleNewSession() {
    setSessionId(null);
    setDraft("");
    setLastResult(null);
    setChatError(null);
    setMessages([]);
    void loadGreetingText("chat", fallbackChatGreeting).then((greeting) => {
      setMessages((current) =>
        current.length === 0
          ? [createMessage("assistant", greeting)]
          : current,
      );
    });
  }

  function handleOpenRecord() {
    if (!lastResult?.registration) {
      return;
    }
    onOpenRecords({
      plateNumber: lastResult.registration.plate_number,
      phone: lastResult.registration.phone,
    });
  }

  return (
    <div className="agentChatGrid">
      <section className="panel chatWorkspace" aria-labelledby="agent-chat-title">
        <div className="panelHeading">
          <div>
            <h2 id="agent-chat-title">Agent 对话</h2>
            <p>访客登记链路入口</p>
          </div>
          <span className={`statusBadge ${completed ? "completed" : "pending"}`}>
            {completed ? "已完成" : sessionId ? "会话中" : "新会话"}
          </span>
        </div>

        {chatError ? (
          <div className="chatError" role="status">
            <CircleAlert size={17} />
            <span>{chatError}</span>
          </div>
        ) : null}

        <div className="chatTranscript" aria-live="polite">
          {messages.map((message) => (
            <div className={`chatBubbleRow ${message.role}`} key={message.id}>
              <div className="chatAvatar">{message.role === "user" ? <UserRound size={17} /> : <Bot size={17} />}</div>
              <div className="chatBubble">{message.content}</div>
            </div>
          ))}
          {sending ? (
            <div className="chatBubbleRow assistant">
              <div className="chatAvatar">
                <Bot size={17} />
              </div>
              <div className="chatBubble mutedBubble">
                <Loader2 className="spin" size={16} />
                正在处理
              </div>
            </div>
          ) : null}
        </div>

        <form className="chatComposer" onSubmit={handleSubmit}>
          <textarea
            aria-label="访客对话输入"
            disabled={sending}
            placeholder={
              completed
                ? "本次登记已完成，请开启新会话"
                : "例如：我是王师傅，车牌沪A12345，手机号13800001234，来蓝色鲸鱼科技送货"
            }
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="composerActions">
            <button className="ghostButton" type="button" onClick={handleNewSession}>
              <Plus size={17} />
              新会话
            </button>
            <button className="primaryButton" type="submit" disabled={!canSend}>
              {sending ? <Loader2 className="spin" size={17} /> : <SendHorizontal size={17} />}
              发送
            </button>
          </div>
        </form>
      </section>

      <aside className="agentInspector">
        <section className="panel inspectorPanel" aria-labelledby="agent-state-title">
          <div className="panelHeading">
            <div>
              <h2 id="agent-state-title">会话状态</h2>
              <p>{sessionId ? shortId(sessionId) : "尚未创建"}</p>
            </div>
            <span className={`statusBadge ${lastResult?.notification?.status ?? "none"}`}>
              {notificationLabel(lastResult?.notification?.status)}
            </span>
          </div>

          <div className="fieldChecklist">
            {fieldOrder.map((fieldName) => {
              const value = fields[fieldName];
              const missing = missingFields.has(fieldName);
              return (
                <div className={`fieldCheck ${value ? "filled" : missing ? "missing" : ""}`} key={fieldName}>
                  <span>{fieldLabels[fieldName]}</span>
                  <strong>{value || (missing ? "待补充" : "-")}</strong>
                </div>
              );
            })}
          </div>

          <div className="agentResultStack">
            <div>
              <span>模型</span>
              <strong>{lastResult?.model_id ?? modelStatus.modelId ?? "-"}</strong>
            </div>
            <div>
              <span>设备</span>
              <strong>{lastResult?.model_device ?? modelStatus.device ?? "-"}</strong>
            </div>
            <div>
              <span>耗时</span>
              <strong>{lastResult?.latency_ms ? `${lastResult.latency_ms} ms` : "-"}</strong>
            </div>
          </div>

          {lastResult?.registration ? (
            <div className="registrationResult">
              <div>
                <span>登记编号</span>
                <strong>{shortId(lastResult.registration.registration_id)}</strong>
              </div>
              <button className="primaryButton" type="button" onClick={handleOpenRecord}>
                查看记录
              </button>
            </div>
          ) : null}
        </section>

        <section className="panel inspectorPanel" aria-labelledby="guard-message-title">
          <div className="panelHeading compact">
            <div>
              <h2 id="guard-message-title">门卫通知</h2>
              <p>{lastResult?.notification?.channel ?? "等待登记完成"}</p>
            </div>
          </div>
          <div className="messageBox agentMessageBox">
            <pre>{lastResult?.guard_message ?? lastResult?.notification?.message ?? "暂无通知内容"}</pre>
          </div>
        </section>
      </aside>
    </div>
  );
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

function VoiceRegistrationPage({ onOpenRecords }: { onOpenRecords: (search: RegistrationSearch) => void }) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [manualText, setManualText] = useState("");
  const [transcriptDraft, setTranscriptDraft] = useState("");
  const [lastResult, setLastResult] = useState<AgentChatResponse | null>(null);
  const [modelStatus, setModelStatus] = useState<ModelStatus>({ modelId: null, device: null });
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const speechSupported = typeof window !== "undefined" && getSpeechRecognitionConstructor() !== null;
  const ttsSupported = typeof window !== "undefined" && "speechSynthesis" in window;
  const completed = lastResult?.is_complete || lastResult?.session_status === "completed";
  const missingFields = new Set(lastResult?.missing_fields ?? []);
  const fields = lastResult?.fields ?? {};
  const canTalk = speechSupported && !sending && !completed;
  const canReplaySpeech = ttsSupported || Boolean(lastResult?.speech?.ok);
  const manualModelCommand = parseModelCommand(manualText);
  const canSubmitManual = manualText.trim().length > 0 && !sending && (!completed || Boolean(manualModelCommand));
  const voiceUrl = `${window.location.origin}/voice`;

  useEffect(() => {
    let cancelled = false;
    void loadGreetingText("voice", fallbackVoiceGreeting).then((greeting) => {
      if (cancelled) {
        return;
      }
      setMessages((current) =>
        current.length === 0
          ? [createMessage("assistant", greeting)]
          : current,
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const speak = useCallback(
    (text: string, audioUrl?: string | null) => {
      if (!text.trim()) {
        return;
      }
      audioRef.current?.pause();
      audioRef.current = null;
      if (ttsSupported) {
        window.speechSynthesis.cancel();
      }
      if (audioUrl) {
        const audio = new Audio(audioUrl);
        audioRef.current = audio;
        audio.onplay = () => setSpeaking(true);
        audio.onended = () => setSpeaking(false);
        audio.onerror = () => setSpeaking(false);
        void audio.play().catch(() => setSpeaking(false));
        return;
      }
      if (!ttsSupported) {
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "zh-CN";
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.onstart = () => setSpeaking(true);
      utterance.onend = () => setSpeaking(false);
      utterance.onerror = () => setSpeaking(false);
      window.speechSynthesis.speak(utterance);
    },
    [ttsSupported],
  );

  const stopSpeaking = useCallback(() => {
    audioRef.current?.pause();
    audioRef.current = null;
    if (ttsSupported) {
      window.speechSynthesis.cancel();
    }
    setSpeaking(false);
  }, [ttsSupported]);

  const submitVoiceText = useCallback(
    async (rawText: string) => {
      const userMessage = rawText.trim();
      const modelCommand = parseModelCommand(userMessage);
      if (!userMessage || sending || (completed && !modelCommand)) {
        return;
      }

      stopSpeaking();
      setTranscriptDraft("");
      setManualText("");
      setSending(true);
      setVoiceError(null);
      setMessages((current) => [...current, createMessage("user", userMessage)]);

      try {
        if (modelCommand) {
          const commandResult = await executeModelCommand(modelCommand);
          if (commandResult.status) {
            setModelStatus(commandResult.status);
          }
          setMessages((current) => [...current, createMessage("assistant", commandResult.reply)]);
          return;
        }

        const result = await sendAgentMessage({
          sessionId,
          userMessage,
          maxNewTokens: 192,
        });
        setSessionId(result.session_id);
        setLastResult(result);
        setMessages((current) => [...current, createMessage("assistant", result.reply)]);
        speak(result.reply, result.speech?.ok ? result.speech.audio_url : null);
      } catch (error) {
        const message = error instanceof Error ? error.message : "语音对话请求失败";
        setVoiceError(message);
        setMessages((current) => [...current, createMessage("assistant", `处理失败：${message}`)]);
      } finally {
        setSending(false);
      }
    },
    [completed, sending, sessionId, speak, stopSpeaking],
  );

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
    setListening(false);
  }, []);

  const startListening = useCallback(() => {
    if (!canTalk) {
      return;
    }
    const SpeechRecognitionCtor = getSpeechRecognitionConstructor();
    if (!SpeechRecognitionCtor) {
      setVoiceError("当前浏览器不支持语音识别");
      return;
    }

    stopSpeaking();
    recognitionRef.current?.abort();
    const recognition = new SpeechRecognitionCtor();
    recognitionRef.current = recognition;
    recognition.lang = "zh-CN";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => {
      setTranscriptDraft("");
      setListening(true);
      setVoiceError(null);
    };
    recognition.onerror = (event) => {
      setListening(false);
      setVoiceError(event.message || `语音识别失败：${event.error}`);
    };
    recognition.onend = () => {
      setListening(false);
    };
    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) {
          finalText += text;
        } else {
          interimText += text;
        }
      }
      const visibleText = `${finalText}${interimText}`.trim();
      setTranscriptDraft(visibleText);
      if (finalText.trim()) {
        recognition.stop();
        void submitVoiceText(finalText.trim());
      }
    };

    try {
      recognition.start();
    } catch (error) {
      setListening(false);
      setVoiceError(error instanceof Error ? error.message : "语音识别启动失败");
    }
  }, [canTalk, stopSpeaking, submitVoiceText]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      audioRef.current?.pause();
      audioRef.current = null;
      if (ttsSupported) {
        window.speechSynthesis.cancel();
      }
    };
  }, [ttsSupported]);

  function handleManualSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitVoiceText(manualText);
  }

  function handleNewSession() {
    recognitionRef.current?.abort();
    stopSpeaking();
    setSessionId(null);
    setMessages([]);
    void loadGreetingText("voice", fallbackVoiceGreeting).then((greeting) => {
      setMessages((current) =>
        current.length === 0
          ? [createMessage("assistant", greeting)]
          : current,
      );
    });
    setManualText("");
    setTranscriptDraft("");
    setLastResult(null);
    setVoiceError(null);
    setSending(false);
    setListening(false);
  }

  function handleOpenRecord() {
    if (!lastResult?.registration) {
      return;
    }
    onOpenRecords({
      plateNumber: lastResult.registration.plate_number,
      phone: lastResult.registration.phone,
    });
  }

  function replayLastReply() {
    const lastAssistantMessage = [...messages].reverse().find((message) => message.role === "assistant");
    if (lastAssistantMessage) {
      speak(lastAssistantMessage.content, lastResult?.speech?.ok ? lastResult.speech.audio_url : null);
    }
  }

  return (
    <div className="voiceGrid">
      <section className="panel voiceStage" aria-labelledby="voice-title">
        <div className="voiceHero">
          <div>
            <span className="voiceEyebrow">Voice Registration</span>
            <h2 id="voice-title">访客语音登记</h2>
            <p>{sessionId ? shortId(sessionId) : "新语音会话"}</p>
          </div>
          <span className={`statusBadge ${completed ? "completed" : listening ? "pending" : "none"}`}>
            {completed ? "已完成" : listening ? "聆听中" : "待输入"}
          </span>
        </div>

        <div className={`voiceOrb ${listening ? "listening" : speaking ? "speaking" : ""}`} aria-hidden="true">
          {listening ? <Mic size={54} /> : speaking ? <Volume2 size={54} /> : <AudioLines size={54} />}
        </div>

        <div className="voiceWave" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>

        <div className="voiceTranscriptBox">
          <span>当前转写</span>
          <strong>{transcriptDraft || (sending ? "正在处理上一句话" : "等待访客说话")}</strong>
        </div>

        {voiceError ? (
          <div className="chatError voiceError" role="status">
            <CircleAlert size={17} />
            <span>{voiceError}</span>
          </div>
        ) : null}

        <div className="voiceControls">
          <button className="voicePrimaryButton" type="button" disabled={!canTalk} onClick={listening ? stopListening : startListening}>
            {listening ? <MicOff size={22} /> : sending ? <Loader2 className="spin" size={22} /> : <Mic size={22} />}
            {listening ? "停止" : sending ? "处理中" : "开始说话"}
          </button>
          <button className="iconButton voiceIconButton" type="button" onClick={stopSpeaking} disabled={!speaking} aria-label="停止播放">
            <Square size={18} />
          </button>
          <button
            className="iconButton voiceIconButton"
            type="button"
            onClick={replayLastReply}
            disabled={!canReplaySpeech || messages.length === 0}
            aria-label="重播回复"
          >
            <Volume2 size={18} />
          </button>
          <button className="iconButton voiceIconButton" type="button" onClick={handleNewSession} aria-label="新语音会话">
            <RotateCcw size={18} />
          </button>
        </div>

        <form className="voiceManualForm" onSubmit={handleManualSubmit}>
          <input
            disabled={sending}
            placeholder="语音不可用时可输入文字"
            value={manualText}
            onChange={(event) => setManualText(event.target.value)}
          />
          <button className="primaryButton" type="submit" disabled={!canSubmitManual}>
            <SendHorizontal size={17} />
            发送
          </button>
        </form>
      </section>

      <section className="panel voiceConversation" aria-labelledby="voice-conversation-title">
        <div className="panelHeading">
          <div>
            <h2 id="voice-conversation-title">对话</h2>
            <p>{speechSupported ? "浏览器语音识别已就绪" : "当前浏览器缺少语音识别"}</p>
          </div>
          <span className={`statusBadge ${canReplaySpeech ? "sent" : "none"}`}>{canReplaySpeech ? "可播报" : "仅文字"}</span>
        </div>

        <div className="chatTranscript voiceTranscript" aria-live="polite">
          {messages.map((message) => (
            <div className={`chatBubbleRow ${message.role}`} key={message.id}>
              <div className="chatAvatar">{message.role === "user" ? <UserRound size={17} /> : <Bot size={17} />}</div>
              <div className="chatBubble">{message.content}</div>
            </div>
          ))}
          {sending ? (
            <div className="chatBubbleRow assistant">
              <div className="chatAvatar">
                <Bot size={17} />
              </div>
              <div className="chatBubble mutedBubble">
                <Loader2 className="spin" size={16} />
                正在登记
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <aside className="voiceSide">
        <section className="panel inspectorPanel" aria-labelledby="voice-fields-title">
          <div className="panelHeading">
            <div>
              <h2 id="voice-fields-title">登记字段</h2>
              <p>{completed ? "已触发门卫通知" : "实时更新"}</p>
            </div>
            <span className={`statusBadge ${lastResult?.notification?.status ?? "none"}`}>
              {notificationLabel(lastResult?.notification?.status)}
            </span>
          </div>

          <div className="fieldChecklist">
            {fieldOrder.map((fieldName) => {
              const value = fields[fieldName];
              const missing = missingFields.has(fieldName);
              return (
                <div className={`fieldCheck ${value ? "filled" : missing ? "missing" : ""}`} key={fieldName}>
                  <span>{fieldLabels[fieldName]}</span>
                  <strong>{value || (missing ? "待补充" : "-")}</strong>
                </div>
              );
            })}
          </div>

          <div className="agentResultStack">
            <div>
              <span>Model</span>
              <strong>{lastResult?.model_id ?? modelStatus.modelId ?? "-"}</strong>
            </div>
            <div>
              <span>Device</span>
              <strong>{lastResult?.model_device ?? modelStatus.device ?? "-"}</strong>
            </div>
          </div>

          {lastResult?.registration ? (
            <div className="registrationResult">
              <div>
                <span>登记编号</span>
                <strong>{shortId(lastResult.registration.registration_id)}</strong>
              </div>
              <button className="primaryButton" type="button" onClick={handleOpenRecord}>
                查看记录
              </button>
            </div>
          ) : null}
        </section>

        <section className="panel voiceQrPanel" aria-labelledby="voice-link-title">
          <div className="panelHeading compact">
            <div>
              <h2 id="voice-link-title">扫码入口</h2>
              <p>二维码目标地址</p>
            </div>
            <QrCode size={19} />
          </div>
          <div className="voiceLinkBox">{voiceUrl}</div>
        </section>
      </aside>
    </div>
  );
}

function pageFromPath(pathname: string): PageKey {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalizedPath === "/voice") {
    return "voice";
  }
  if (normalizedPath === "/agent") {
    return "agent";
  }
  return "records";
}

function pathForPage(page: PageKey): string {
  if (page === "voice") {
    return "/voice";
  }
  if (page === "agent") {
    return "/agent";
  }
  return "/";
}

function App() {
  const [activePage, setActivePage] = useState<PageKey>(() => pageFromPath(window.location.pathname));
  const [search, setSearch] = useState<RegistrationSearch>(emptySearch);
  const [submittedSearch, setSubmittedSearch] = useState<RegistrationSearch>(emptySearch);
  const [registrations, setRegistrations] = useState<VisitorRegistration[]>([]);
  const [notifications, setNotifications] = useState<GuardNotification[]>([]);
  const [sessions, setSessions] = useState<VisitorSession[]>([]);
  const [health, setHealth] = useState<BackendHealth | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const notificationMap = useMemo(() => buildNotificationMap(notifications), [notifications]);
  const selectedRegistration = useMemo(
    () => registrations.find((registration) => registration.registration_id === selectedId) ?? null,
    [registrations, selectedId],
  );
  const selectedNotification = selectedRegistration ? notificationMap.get(selectedRegistration.registration_id) ?? null : null;

  const loadDashboard = useCallback(async (nextSearch: RegistrationSearch) => {
    setLoading(true);
    setError(null);
    try {
      const [healthResult, registrationsResult, notificationsResult, sessionsResult] = await Promise.allSettled([
        getHealth(),
        getRegistrations(nextSearch, 100),
        getNotifications(),
        getSessions(),
      ]);

      const healthValue = healthResult.status === "fulfilled" ? healthResult.value : null;
      const registrationValues =
        registrationsResult.status === "fulfilled"
          ? filterRegistrations(registrationsResult.value, nextSearch)
          : demoDataEnabled
            ? filterRegistrations(sampleRegistrations, nextSearch)
            : [];
      const notificationValues =
        notificationsResult.status === "fulfilled"
          ? notificationsResult.value
          : demoDataEnabled
            ? sampleNotifications
            : [];
      const sessionValues =
        sessionsResult.status === "fulfilled" ? sessionsResult.value : demoDataEnabled ? sampleSessions : [];
      const anyRejected = [healthResult, registrationsResult, notificationsResult, sessionsResult].some(
        (result) => result.status === "rejected",
      );

      setHealth(healthValue);
      setRegistrations(registrationValues);
      setNotifications(notificationValues);
      setSessions(sessionValues);
      setOffline(anyRejected);
      setError(
        anyRejected
          ? demoDataEnabled
            ? "后端未完全就绪，当前显示演示数据或部分实时数据。"
            : "后端未完全就绪，暂时无法加载实时数据。"
          : null,
      );
      setSelectedId((currentId) => {
        if (registrationValues.some((registration) => registration.registration_id === currentId)) {
          return currentId;
        }
        return registrationValues[0]?.registration_id ?? null;
      });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadSelectedDetail = useCallback(async (registration: VisitorRegistration | null) => {
    if (!registration) {
      setDetail(null);
      return;
    }
    if (registration.session_id.startsWith("demo-session")) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    try {
      setDetail(await getSessionDetail(registration.session_id));
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard(emptySearch);
  }, [loadDashboard]);

  useEffect(() => {
    if (activePage !== "records") {
      return undefined;
    }

    const intervalId = window.setInterval(() => {
      if (!loading && document.visibilityState === "visible") {
        void loadDashboard(submittedSearch);
      }
    }, dashboardPollIntervalMs);

    return () => window.clearInterval(intervalId);
  }, [activePage, loadDashboard, loading, submittedSearch]);

  useEffect(() => {
    void loadSelectedDetail(selectedRegistration);
  }, [loadSelectedDetail, selectedRegistration]);

  useEffect(() => {
    function handlePopState() {
      setActivePage(pageFromPath(window.location.pathname));
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  function handleSubmit() {
    setSubmittedSearch(search);
    void loadDashboard(search);
  }

  function handleReset() {
    setSearch(emptySearch);
    setSubmittedSearch(emptySearch);
    void loadDashboard(emptySearch);
  }

  function handleOpenRecords(nextSearch: RegistrationSearch) {
    handleSelectPage("records");
    setSearch(nextSearch);
    setSubmittedSearch(nextSearch);
    void loadDashboard(nextSearch);
  }

  function handleSelectPage(page: PageKey) {
    setActivePage(page);
    const nextPath = pathForPage(page);
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, "", nextPath);
    }
  }

  const visibleRegistrations = useMemo(
    () => filterRegistrations(registrations, submittedSearch),
    [registrations, submittedSearch],
  );
  const pageTitle =
    activePage === "agent" ? "Agent 对话入口" : activePage === "voice" ? "扫码语音登记" : "访客登记记录";
  const pageSubtitle =
    activePage === "agent"
      ? "文字验证接入后端业务链路"
      : activePage === "voice"
        ? "浏览器语音识别、TTS 与登记链路"
        : "车辆、手机号、会话与门卫通知";

  return (
    <div className="appShell">
      <Sidebar activePage={activePage} onSelectPage={handleSelectPage} />
      <main className="mainArea">
        <TopBar
          health={health}
          offline={offline}
          loading={loading}
          onRefresh={() => loadDashboard(submittedSearch)}
          title={pageTitle}
          subtitle={pageSubtitle}
        />

        {error ? (
          <div className="noticeBar" role="status">
            <CircleAlert size={17} />
            <span>{error}</span>
          </div>
        ) : null}

        {activePage === "agent" ? (
          <AgentChatPage onOpenRecords={handleOpenRecords} />
        ) : activePage === "voice" ? (
          <VoiceRegistrationPage onOpenRecords={handleOpenRecords} />
        ) : (
          <div className="contentGrid">
            <div className="leftColumn">
              <SearchPanel
                search={search}
                loading={loading}
                resultCount={visibleRegistrations.length}
                onSearchChange={setSearch}
                onSubmit={handleSubmit}
                onReset={handleReset}
              />
              <SummaryStrip registrations={visibleRegistrations} sessions={sessions} notifications={notifications} />
              <RecordsTable
                registrations={visibleRegistrations}
                notificationMap={notificationMap}
                selectedId={selectedId}
                loading={loading}
                onSelect={(registration) => setSelectedId(registration.registration_id)}
              />
            </div>

            <aside className="rightColumn">
              <RecordDetail
                registration={selectedRegistration}
                notification={selectedNotification}
                detail={detail}
                loading={detailLoading}
              />
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;

