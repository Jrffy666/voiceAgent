# VoiceAgent 当前实现评估

评估日期：2026-07-14

## 当前结论

项目已经形成两条相互隔离的生产链路：

```text
访客电话 -> Vapi -> Vapi Ingress Worker -> Core Worker -> D1 / Queue / 企业微信
门卫浏览器 -> Cloudflare Access -> Frontend Worker -> GuardQueryAgent
                                             |-> 个人 Qwen API（默认）
                                             |-> Workers AI（可选）
                                             `-> 4 个只读工具 -> Core Worker -> D1
```

Qwen 不持有 D1 绑定，也不能执行任意 SQL。Frontend Worker 在 Agent 路由前验证 Access JWT，按用户身份哈希选择 Durable Object，并剥离 Access 凭据后再转发。Core Worker 仅暴露访问汇总、峰值时段、访客候选和访客统计四个参数化内部接口。

## 已实现

- `ai-agent`：带 Bearer 鉴权的 OpenAI-compatible Qwen API；支持同步/SSE、`tools/tool_calls`、模型切换、并发和请求上限；历史访客登记提示词与旧 CLI/回归代码已删除。
- Frontend：门卫助手聊天页、常用问题、流式状态、停止/清空、错误提示；会话由 `GuardQueryAgent` Durable Object 持久化并按 Access 用户隔离。
- Core/D1：上海时区的今天/本周/上周/本月/上月/自定义范围；起始包含、结束不包含；按小时/日期/星期聚合；同名手机号后四位消歧；审计不保存完整手机号或查询结果。
- 安全：固定工具白名单、D1 bind 参数、16KB 工具请求上限、个人 Qwen API 256KB 上限、至少 32 字符 API Key、未知字段与未知工具拒绝。
- CI：Python FakeRuntime API 测试、Frontend Agent 边界测试、D1/Worker/Vapi 测试、类型生成检查与 Wrangler dry-run。

## 生产启用前的外部配置

代码完成后仍需由部署者完成以下账户侧操作：

1. 为个人 Qwen 主机配置长期运行的 HTTPS Tunnel，并确保只开放 API 所需端点。
2. 在 Frontend Worker 设置 `QWEN_BASE_URL`、`QWEN_API_KEY`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`。
3. 应用 D1 `0003_guard_query_analytics.sql` 后再部署 Core 和 Frontend Worker。
4. 用真实 Access 用户完成三个问题的验收，并观察 Agent 日志、D1 查询审计和模型主机容量。

## 设计取舍

- 默认使用个人 Qwen API，可复用本地权重且不产生 Workers AI 推理费用；代价是需要持续在线的 GPU 主机和 Tunnel。
- Workers AI 保留为配置级替代来源，适合不维护本地主机的部署，但按 Cloudflare 的 Neurons 计量。
- Agent 框架采用 Cloudflare Agents SDK，主要用于用户级状态、WebSocket/SSE 聊天和 Durable Object 生命周期；数据访问仍保持普通领域服务，避免把权限交给模型。
