# VoiceAgent

面向园区门岗的 AI 访客系统（面试 Project）：Vapi 负责电话访客登记；门卫可在 Cloudflare Access 保护的看板中，用自然语言查询“本周一共多少访问车辆”“什么时间段访问最多”“张师傅这个月来了几次”等信息。

## 架构

```mermaid
flowchart LR
    V[访客来电] <--> VA[Vapi<br/>ASR / 对话 / TTS]
    VA -->|Bearer Webhook| VI[Vapi Ingress Worker]
    VI -->|Service Binding| C[私有 Core Worker]
    C --> D[(Cloudflare D1)]
    C --> Q[Cloudflare Queue] --> W[企业微信]

    G[门卫浏览器] -->|Cloudflare Access| F[Frontend Worker]
    F --> A[GuardQueryAgent<br/>Durable Object]
    A <--> L[个人 Qwen API<br/>OpenAI-compatible]
    A -.可选.-> CF[Cloudflare Workers AI]
    A -->|4 个只读工具 / Service Binding| C
```

Qwen 只理解问题、选择工具并组织答案；D1 仅由 Core Worker 通过固定参数化查询访问，模型拿不到数据库凭据或任意 SQL。Agent 按 Access 用户隔离会话，并记录脱敏查询审计。

## 部署

前置：Node.js 22、Python 3.11+、Cloudflare/Vapi 账号、企业微信机器人；个人 Qwen 机器需已下载模型权重。

```powershell
# 1. 安装依赖并登录
cd ai-agent; python -m pip install -r requirements.txt
cd ..\backend; npm.cmd ci; npx.cmd wrangler login
cd ..\frontend; npm.cmd ci

# 2. 首次创建资源；将 D1 database_id 写入 backend/wrangler.jsonc
cd ..\backend
npx.cmd wrangler d1 create voice-agent
npx.cmd wrangler queues create voice-agent-notifications
npx.cmd wrangler queues create voice-agent-notifications-dlq

# 3. 启动个人 Qwen API，并用长期 HTTPS Tunnel 暴露 /v1
cd ..\ai-agent
$env:QWEN_API_KEY = "<至少 32 字符随机密钥>"
$env:QWEN_MODEL_ID = "qwen3.5-2b"
.\scripts\run_qwen_server.bat

# 4. 数据库、Core 与 Vapi Ingress
cd ..\backend
npx.cmd wrangler secret put WECOM_WEBHOOK_URL --config wrangler.jsonc
npx.cmd wrangler secret put VAPI_WEBHOOK_SECRET --config wrangler.vapi.jsonc
npm.cmd run d1:baseline:check:remote
npm.cmd run d1:migrate:remote
npm.cmd run d1:schema:verify:remote
npm.cmd run deploy:worker
npm.cmd run deploy:vapi-worker

# 5. Frontend + GuardQueryAgent
cd ..\frontend
npx.cmd wrangler secret put ACCESS_TEAM_DOMAIN
npx.cmd wrangler secret put ACCESS_AUD
npx.cmd wrangler secret put QWEN_BASE_URL   # https://<qwen-domain>/v1
npx.cmd wrangler secret put QWEN_API_KEY    # 与个人 Qwen API 一致
npm.cmd run deploy
```

最后将 Vapi Server URL 指向 `https://<ingress>/webhooks/vapi`，Bearer Token 与 `VAPI_WEBHOOK_SECRET` 一致。完整 CI/CD 与回滚说明见 [docs/CI_CD.md](docs/CI_CD.md)。

## 环境变量

| 变量 | 位置 | 用途 |
| --- | --- | --- |
| `QWEN_API_KEY` | Qwen API + Frontend Secret | Qwen Bearer 鉴权，至少 32 字符且两端一致 |
| `QWEN_MODEL_ID` | Qwen API | 本地模型目录名，默认 `qwen3.5-2b` |
| `QWEN_BASE_URL` | Frontend Secret | 个人 API 的 HTTPS `/v1` 地址 |
| `QWEN_MODEL` / `LLM_PROVIDER` | Frontend Vars | 模型名；`qwen_api`（默认）或 `workers_ai` |
| `WORKERS_AI_MODEL` | Frontend Var | 可选的 Workers AI 模型 |
| `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` | Frontend Secrets | Cloudflare Access JWT 校验 |
| `WECOM_WEBHOOK_URL` | Core Secret | 企业微信通知 |
| `VAPI_WEBHOOK_SECRET` | Ingress Secret | Vapi Bearer 校验 |
