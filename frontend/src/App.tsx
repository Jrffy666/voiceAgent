import {
  Bell,
  Building2,
  CheckCircle2,
  CircleAlert,
  Database,
  FileText,
  Loader2,
  MessageSquareText,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Table2,
  X,
} from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

import {
  getHealth,
  getNotifications,
  getRegistrations,
  getSessionDetail,
  getSessions,
} from "./api";
import { filterRegistrations, hasSearch } from "./search";
import { sampleNotifications, sampleRegistrations, sampleSessions } from "./sampleData";
import type {
  BackendHealth,
  GuardNotification,
  HealthState,
  RegistrationSearch,
  SessionDetail,
  VisitorRegistration,
  VisitorSession,
} from "./types";

const demoDataEnabled = import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_DATA === "true";
const dashboardPollIntervalMs = 15_000;

const emptySearch: RegistrationSearch = {
  plateNumber: "",
  phone: "",
};

type PageKey = "records";

const navItems = [
  { label: "Records", icon: Table2, page: "records" as const },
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

type DisplayHealthState = HealthState | "external";

function statusLabel(state: DisplayHealthState): string {
  switch (state) {
    case "ok":
      return "在线";
    case "not_ready":
      return "未就绪";
    case "offline":
      return "离线";
    case "external":
      return "外部";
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
  const voiceAgent: DisplayHealthState =
    !offline && health?.dependencies?.voice_agent?.status === "external"
      ? "external"
      : dependencyState(health?.dependencies?.voice_agent?.ok, offline);

  return (
    <header className="topbar">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="topbarActions">
        <StatusPill label="Backend" state={backend} />
        <StatusPill label="Database" state={database} meta={health?.dependencies?.database?.timezone} />
        <StatusPill label="Vapi" state={voiceAgent} meta={health?.dependencies?.voice_agent?.provider ?? undefined} />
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

function App() {
  const [activePage, setActivePage] = useState<PageKey>("records");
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
    if (window.location.pathname !== "/") {
      window.history.replaceState({}, "", "/");
    }
    void loadDashboard(emptySearch);
  }, [loadDashboard]);

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      if (!loading && document.visibilityState === "visible") {
        void loadDashboard(submittedSearch);
      }
    }, dashboardPollIntervalMs);

    return () => window.clearInterval(intervalId);
  }, [loadDashboard, loading, submittedSearch]);

  useEffect(() => {
    void loadSelectedDetail(selectedRegistration);
  }, [loadSelectedDetail, selectedRegistration]);

  function handleSubmit() {
    setSubmittedSearch(search);
    void loadDashboard(search);
  }

  function handleReset() {
    setSearch(emptySearch);
    setSubmittedSearch(emptySearch);
    void loadDashboard(emptySearch);
  }

  function handleSelectPage(page: PageKey) {
    setActivePage(page);
    if (window.location.pathname !== "/") {
      window.history.replaceState({}, "", "/");
    }
  }

  const visibleRegistrations = useMemo(
    () => filterRegistrations(registrations, submittedSearch),
    [registrations, submittedSearch],
  );
  const pageTitle = "访客登记记录";
  const pageSubtitle = "车辆、手机号、会话与门卫通知";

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
      </main>
    </div>
  );
}

export default App;
