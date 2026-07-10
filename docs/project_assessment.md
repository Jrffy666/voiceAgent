# VoiceAgent 项目评估与下一阶段计划

评估日期：2026-07-10

2026-07-11 清理与上线更新：

- Vapi Assistant、Vapi ingress 和 Cloudflare Core Worker 已完成接入并部署。
- Backend 已不再调用本地 Qwen、ASR 或 TTS；本地 `ai-agent` 仅保留为历史回归代码。
- Frontend 已收敛为 Records 看板，Agent/Voice 页面、浏览器 ASR/TTS、模型/聊天/greeting API 和对应样式已删除。
- `/api/greeting` 旧接口已从 Node 与 Worker 入口移除；前端边缘代理只保留健康检查和 Records 查询路由。
- 最新部署：Core Worker `82c9ebcf-67c3-4c1b-8c44-1d25a55ccea6`，Frontend Worker `e8675c75-08d1-4e12-b937-f251e2044dd5`。

本文后续章节中的“尚未接入本地 AI Agent”与旧聊天/浏览器语音描述是迁移前快照，不代表当前生产链路。

## 1. 当前结论

项目已完成第一阶段云迁移：

- Frontend 已部署为 Cloudflare Worker Static Assets。
- Cloudflare Access 负责用户身份验证。
- Frontend 通过私有 Service Binding 调用 `voice-agent-api`。
- Backend Cloudflare Worker 已绑定 D1、Queue 和 Cron Trigger。
- PostgreSQL 的 194 条历史记录已迁移到 APAC 区域的 D1，表记录数核对一致。
- 企业微信通知已改为 Queue 消费、条件认领、幂等状态更新和定时补偿。
- 本地 ASR、TTS 和 `voice-media/` 已移除。
- 电话语音能力将由 Vapi 提供。

项目尚未完全上线。当前主要缺口是 Vapi 接入和云端 Backend 到本地 AI Agent 的安全连接。

## 2. 当前目标架构

```text
Browser
  -> Cloudflare Access
  -> voice-agent-frontend Worker
  -> Service Binding
  -> voice-agent-api Worker
       -> D1
       -> Cloudflare Queue
       -> WeCom webhook
       -> Cloudflare Tunnel
       -> local AI Agent

Caller
  <-> Vapi (phone / ASR / TTS)
  <-> authenticated Vapi ingress Worker
  <-> voice-agent-api
```

职责边界：

- Vapi：电话号码、通话媒体、ASR、TTS、打断和通话控制。
- Backend：字段校验、会话状态、登记、通知和电话生命周期。
- AI Agent：本地文本推理，不负责数据库和业务副作用。
- D1：云端权威业务数据。
- Queue：异步通知和失败重试。
- Frontend：登录后的查询、文本调试和运营界面。

## 3. 已实现能力

### 3.1 Frontend

- Cloudflare Workers Static Assets 部署。
- SPA fallback。
- Cloudflare Access JWT 校验。
- 用户级访问控制。
- 同源 API BFF。
- 私有 Service Binding，不再保存 Backend Origin 或 API Key。

### 3.2 Backend Worker

- D1 Repository。
- 固定领域级原子写入接口 `commitChatTurn`。
- D1 `batch()` 原子提交会话、轮次、登记和通知。
- 同会话租约锁。
- Queue 通知生产者、消费者、重试和 Cron 补偿。
- 查询、聊天、模型和电话生命周期 API。
- TTS/ASR 不再属于 Backend。

### 3.3 D1

当前核心表：

```text
visitor_sessions
visitor_registrations
conversation_turns
guard_notifications
telephony_calls
telephony_events
telephony_turns
session_locks
```

迁移结果：

```text
visitor_sessions       45
visitor_registrations  25
conversation_turns     99
guard_notifications    25
telephony_calls         0
telephony_events        0
telephony_turns         0
```

### 3.4 电话领域模型

Backend 保留供应商无关的数据：

- provider 和 provider_call_id。
- caller/callee。
- ringing、answered、listening、processing、speaking 和终态。
- transcript、recording URI 和 ASR confidence。
- ASR、LLM、notification、TTS 和 total latency。
- provider event 和 turn 幂等键。

这些字段可直接接收 Vapi webhook 数据，不代表 Backend 自己运行 ASR/TTS。

## 4. 当前遗留内容

### 4.1 本地 AI Agent 尚未接通云端

远端 Worker 不能访问 `127.0.0.1:8001`。需要：

1. 将本地 AI Agent 通过长期运行的 Cloudflare Tunnel 暴露。
2. 使用 Access Service Token 或等价的机器身份保护入口。
3. 在 Worker 中设置 Tunnel URL 和客户端凭据。
4. 验证超时、并发限制和断线行为。

在此完成前，D1 查询可用，但云端聊天不能稳定调用本地模型。

### 4.2 Vapi 尚未接入

当前缺少：

- 面向 Vapi 的公网 webhook ingress。
- Webhook 验签或共享密钥认证。
- Vapi call/message/event 到电话领域模型的映射。
- Vapi tool call 到文本业务服务的适配。
- 重放保护和 provider event 幂等。
- 通话结束、失败、取消和转人工策略。
- Vapi 环境配置和端到端测试。

### 4.3 PostgreSQL 兼容代码仍存在

历史数据已经迁移，但以下本地兼容代码尚未删除：

- `pg` 依赖。
- PostgreSQL Repository。
- 初始化 schema 和本地启动脚本。
- Memory/PostgreSQL 过渡分支。

应在 Vapi、Cloudflare Tunnel 和 D1 业务回归完成后统一移除。此前保留本地 PostgreSQL 数据目录作为迁移备份。

### 4.4 Legacy Asterisk 原型

`telephony/` 中仍保留 Asterisk + 本地 ASR/TTS 原型，仅作为历史参考，不属于活动运行链路。Vapi 接入稳定后应删除该适配器，保留 Backend 中供应商无关的电话领域模型。

## 5. 下一阶段优先级

### P0-1：设计 Vapi ingress

推荐拆分独立 Worker：

```text
voice-agent-vapi-ingress
  -> 验证 Vapi 请求
  -> 规范化事件
  -> Service Binding 调用 voice-agent-api
```

不要直接公开内部 `voice-agent-api`。Ingress 只暴露 Vapi 必需的最小路由。

### P0-2：接通本地 AI Agent

- 建立正式 Cloudflare Tunnel，不使用临时 TryCloudflare 地址作为生产配置。
- 限制 Tunnel 仅允许 Backend Worker 的机器身份。
- 给 AI 请求设置有界超时和容量保护。
- 本地机器离线时返回可理解的 Vapi fallback 行为。

### P0-3：实现 Vapi 会话适配

需要固定映射：

```text
Vapi call.id       -> provider_call_id
Backend call_id    -> internal telephone call
Backend session_id -> visitor registration session
Vapi transcript    -> /api/chat user_message
Backend reply      -> Vapi assistant/tool result
```

### P0-4：安全和幂等

- 验证 Vapi webhook 来源。
- 保存 provider_event_id 并使用唯一约束。
- 重复 webhook 必须返回同一结果。
- 敏感日志不得输出手机号、完整 transcript 或 webhook secret。
- 管理查询继续只通过 Access 前端开放。

### P0-5：清理过渡代码

完成云端端到端回归后：

1. 删除 PostgreSQL Repository 和 `pg`。
2. 删除本地 PostgreSQL启动与初始化代码。
3. 删除 legacy Asterisk adapter。
4. 删除 frontend 浏览器语音临时实现。
5. 更新部署和运维文档。

## 6. 已完成验证

迁移阶段已完成：

```text
Backend Node typecheck          通过
Backend Worker typecheck        通过
D1 Repository tests             5/5 通过
Backend mock smoke              通过
Backend route smoke             通过
Telephony dialogue smoke        通过
Telephony persistence smoke     通过
Frontend production build       通过
D1 source/destination counts    一致
API Worker deployment           成功
Frontend Service Binding deploy 成功
```

本地 ASR/TTS 删除后的最新代码尚未重新运行测试或重新部署。

## 7. 最终判断

项目的云端控制面和数据面已经建立，架构方向从“本地完整语音栈”调整为“Cloudflare 业务后端 + 本地文本推理 + Vapi 托管电话媒体”。

下一步不应继续扩展本地 ASR/TTS 或 Asterisk，而应集中完成：

1. Vapi ingress 和鉴权。
2. Cloudflare Tunnel 到本地 AI Agent。
3. Vapi 电话端到端回归。
4. 最终删除 PostgreSQL 和 legacy telephony 代码。

