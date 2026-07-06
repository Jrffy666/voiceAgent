# Frontend 后续开发与联调计划

本文档记录前端完成后的推荐工作顺序。目标是先把真实文本链路跑稳，再补真实通知、语音能力和演示材料。

## 总体顺序

推荐顺序：

```text
1. 完整联调真实链路
2. 验证前端使用真实后端数据
3. 接入真实 WeCom/微信通知适配器
4. 增加本地语音 Demo
5. 准备最终演示与答辩材料
```

不要在完成第 1、2 步之前继续堆新 UI。当前最重要的是确认：

```text
frontend -> backend -> ai-agent -> PostgreSQL -> guard_notifications -> frontend 查询
```

这条链路能稳定跑通。

## 1. 完整联调真实链路

### 目标

启动所有本地服务，跑一次真实访客登记流程，并确认登记结果进入 PostgreSQL。

### 启动顺序

1. 启动 PostgreSQL。

Docker 方式：

```powershell
docker compose -f docker-compose.postgres.yml up -d
```

本机 PostgreSQL 方式：

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\init_local_postgres.ps1
```

2. 初始化数据库 schema。

```powershell
cd backend
npm.cmd run db:init
```

3. 启动 ai-agent。

```powershell
cd ..
.\ai-agent\scripts\run_qwen_server.bat
```

4. 启动 backend。

```powershell
cd backend
npm.cmd run dev
```

5. 启动 frontend。

开发模式：

```powershell
cd frontend
npm.cmd run dev
```

如果 dev server 在当前环境中不稳定，可以使用构建产物预览：

```powershell
cd frontend
npm.cmd run build
npm.cmd run serve:dist -- 5173 127.0.0.1
```

访问：

```text
http://127.0.0.1:5173/
```

### 验收标准

- `backend /health` 返回 `status: ok`。
- Database schema ready。
- AI Agent model loaded。
- `POST /api/chat` 能完成一条访客登记。
- PostgreSQL 中出现：
  - `visitor_sessions`
  - `visitor_registrations`
  - `conversation_turns`
  - `guard_notifications`
- 前端能查到刚生成的真实记录。

## 2. 验证前端使用真实数据

### 目标

确认前端不是只展示本地预览数据，而是正确读取后端 API。

### 检查点

前端顶部状态栏应显示：

```text
Backend 在线
Database 在线
AI Agent 在线
```

前端查询应覆盖：

- 只输入车牌号可以查到记录。
- 只输入手机号可以查到记录。
- 同时输入车牌号和手机号可以查到匹配记录。
- 输入不存在的车牌或手机号时显示空结果。
- 记录详情中能看到门卫通知内容。

### 相关接口

```text
GET /health
GET /api/registrations?plate_number=<plate>&phone=<phone>&limit=100
GET /api/notifications
GET /api/sessions
GET /api/sessions/:sessionId
```

### 验收标准

- 前端状态栏不再显示离线预览提示。
- 查询结果来自真实数据库。
- 查询过滤结果和数据库记录一致。
- 记录详情里的 `session_id`、`entry_time`、通知状态与后端返回一致。

## 3. 接入真实 WeCom/微信通知适配器

### 目标

把当前 `local_console` 通知记录升级为真实 WeCom 群机器人 webhook 推送。

### 推荐实现

新增后端通知适配器：

```text
backend/src/adapters/notifications/
  notificationSender.ts
  localConsoleSender.ts
  wecomWebhookSender.ts
```

新增环境变量：

```text
NOTIFICATION_CHANNEL=wecom_webhook
WECOM_WEBHOOK_URL=<robot-webhook-url>
```

通知发送逻辑建议：

```text
registration completed
  -> create guard notification as pending
  -> call sender
  -> update status to sent or failed
  -> save failure_reason on failure
```

### 验收标准

- 完成登记后，企业微信群收到完整消息。
- 成功时 `guard_notifications.status = sent`。
- 失败时 `guard_notifications.status = failed` 且保存 `failure_reason`。
- 前端能显示通知状态。
- 不因为 WeCom 推送失败而丢失登记记录。

## 4. 增加本地语音 Demo

### 目标

在文本链路稳定后，再加本地语音输入和语音播报。

### 推荐阶段

先做浏览器或本地音频 Demo，不要直接做真实电话。

```text
microphone/uploaded audio
  -> ASR
  -> backend /api/chat
  -> ai-agent
  -> backend
  -> TTS
  -> browser playback
```

### 可选技术

ASR：

```text
Faster-Whisper
SenseVoice
Cloud ASR
```

TTS：

```text
Edge TTS
Qwen3-TTS or local TTS
Voice platform TTS
```

### 验收标准

- 语音输入能正确转成文本。
- 文本进入现有 backend/ai-agent 流程。
- Agent 回复能被播报。
- 完整登记后仍然生成同一套数据库记录和门卫通知。
- 能记录关键延迟：
  - ASR latency
  - LLM latency
  - TTS latency
  - total time to notification

## 5. 准备最终演示与答辩材料

### 目标

让项目能被稳定演示，并且架构选择容易解释。

### README 需要补充

- 一键或分步启动说明。
- 服务端口说明。
- 环境变量说明。
- 前端使用说明。
- 常见问题排查。
- 已完成能力。
- 已知限制。
- 后续计划。

### 演示脚本

建议准备一条 1-2 分钟演示流程：

```text
1. 打开前端 dashboard
2. 展示系统健康状态
3. 发起一条访客登记对话
4. Agent 收集车牌、公司、手机号、来访事由
5. 后端生成 entry_time
6. 数据库保存登记记录
7. 生成并发送门卫通知
8. 前端按车牌或手机号查到记录
9. 打开记录详情展示会话和通知内容
```

### 答辩重点

- 为什么 Python 负责本地模型，TypeScript 负责后端和前端。
- 为什么 backend 拥有 `entry_time`、持久化和副作用。
- 为什么 ai-agent 不直接操作数据库、不发通知、不控制闸机。
- 为什么先做文本链路，再做语音链路。
- 当前 WeCom、语音、电话接入的风险和隔离方式。

## 当前优先级

最高优先级：

```text
启动真实服务并跑通完整文本链路。
```

完成后再进入：

```text
WeCom webhook -> 本地语音 Demo -> 电话集成 -> 演示材料
```

