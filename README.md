# VoiceAgent

> 面向园区门岗的 AI 语音访客登记系统。

访客拨打电话后，Vapi 负责语音识别、对话与语音合成，并收集车牌号、受访单位、手机号和来访事由；Cloudflare Worker 完成二次校验、持久化和异步通知，门岗可在 Web 看板中查看登记结果。

## 架构

```mermaid
flowchart LR
    A[访客来电] <--> B[Vapi Assistant<br/>ASR / LLM / TTS]
    B -->|Bearer Webhook / Tool Call| C[公网 Vapi Ingress Worker]
    C -->|Service Binding| D[私有 Core Worker]
    D --> E[(Cloudflare D1)]
    D --> F[Cloudflare Queue]
    F --> G[企业微信群机器人]
    H[门岗浏览器] -->|Cloudflare Access| I[React 前端 Worker]
    I -->|Service Binding| D
```

技术栈：React + TypeScript + Vite、Cloudflare Workers / D1 / Queues / Access、Vapi、企业微信。

## 部署

前置：Node.js 22、Cloudflare 账号、Vapi Assistant、企业微信群机器人 Webhook。PowerShell 部署命令如下：

```powershell
# 1. 安装依赖并登录
cd backend
npm.cmd ci
npx.cmd wrangler login
cd ..\frontend
npm.cmd ci

# 2. 仅首次部署：创建资源，并将返回的 database_id 写入 backend/wrangler.jsonc
cd ..\backend
npx.cmd wrangler d1 create voice-agent
npx.cmd wrangler queues create voice-agent-notifications
npx.cmd wrangler queues create voice-agent-notifications-dlq

# 3. Core Worker
npx.cmd wrangler secret put WECOM_WEBHOOK_URL --config wrangler.jsonc
npm.cmd run d1:baseline:check:remote
npm.cmd run d1:migrate:remote
npm.cmd run d1:schema:verify:remote
npm.cmd run deploy:worker

# 4. Vapi Ingress Worker
npx.cmd wrangler secret put VAPI_WEBHOOK_SECRET --config wrangler.vapi.jsonc
npm.cmd run deploy:vapi-worker

# 5. Frontend Worker（先在 Cloudflare Access 创建应用并取得团队域名和 AUD）
cd ..\frontend
npx.cmd wrangler secret put ACCESS_TEAM_DOMAIN --config wrangler.jsonc
npx.cmd wrangler secret put ACCESS_AUD --config wrangler.jsonc
npm.cmd run deploy
```

最后将 Vapi Server URL 设为 `https://voice-agent-vapi-ingress.<子域>.workers.dev/webhooks/vapi`，使用与 `VAPI_WEBHOOK_SECRET` 相同的 Bearer Token，并绑定工具 `submit_visitor_registration`。访问 Ingress `/live`、前端 `/health`，再完成一次测试来电即可验收。

## 环境变量

| 变量 | 位置 | 说明 |
| --- | --- | --- |
| `WECOM_WEBHOOK_URL` | Core Worker Secret | 企业微信群机器人 Webhook，必填 |
| `VAPI_WEBHOOK_SECRET` | Ingress Worker Secret | 校验 Vapi Bearer 请求，必填 |
| `ACCESS_TEAM_DOMAIN` | Frontend Worker Secret | Cloudflare Access 团队域名，必填 |
| `ACCESS_AUD` | Frontend Worker Secret | Access Application AUD，必填 |

`NOTIFICATION_CHANNEL`、`NOTIFICATION_RETRY_DELAY_SECONDS` 和 `VAPI_REGISTRATION_TOOL_NAME` 已写入 Wrangler 配置。密钥不得提交到 Git；本地开发变量见 `backend/.env.example` 与 `frontend/.env.example`。

GitHub Actions 自动部署所需的账号、令牌和冒烟测试变量见 [`docs/CI_CD.md`](docs/CI_CD.md)。
