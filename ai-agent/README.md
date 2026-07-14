# 个人 Qwen API

该目录只负责运行本地 Qwen 模型，并提供经过 Bearer 鉴权的 OpenAI-compatible API。业务提示词、D1 查询和权限控制均位于 Cloudflare Frontend/Core Worker；本服务不连接数据库，也不包含访客登记历史提示词。

## 接口

| 接口 | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 否 | 进程、模型和设备状态 |
| `GET /v1/models` | Bearer | 可用本地模型 |
| `POST /v1/chat/completions` | Bearer | 同步或 SSE 流式聊天，兼容 OpenAI `tools/tool_calls` |
| `GET/POST /admin/model` | Bearer | 查看或切换已下载模型 |

服务限制请求体、消息数、输出 token 和并发；同一时间仅执行一个模型推理，繁忙时返回 `429`。模型输出中的 Qwen XML 工具调用会转换为 OpenAI `tool_calls`，未知工具会被拒绝。

## 启动

```powershell
cd ai-agent
python -m pip install -r requirements.txt
$env:QWEN_API_KEY = "<至少 32 字符的随机密钥>"
$env:QWEN_MODEL_ID = "qwen3.5-2b"       # 可选
$env:QWEN_MAX_BODY_BYTES = "262144"     # 可选
.\scripts\run_qwen_server.bat
```

默认监听 `http://127.0.0.1:8001`。生产环境应使用长期运行的 HTTPS Tunnel 将其暴露为 `https://<域名>/v1`，并在 Frontend Worker 中配置相同的 `QWEN_API_KEY`；不要将本地端口直接开放到公网。

```powershell
$headers = @{ Authorization = "Bearer $env:QWEN_API_KEY" }
$body = @{
  model = "qwen3.5-2b"
  messages = @(@{ role = "user"; content = "你好" })
} | ConvertTo-Json -Depth 8
Invoke-RestMethod http://127.0.0.1:8001/v1/chat/completions `
  -Method Post -Headers $headers -ContentType "application/json" -Body $body
```

模型权重放在 `models/<model-id>/`，不会提交到 Git。默认识别 `qwen3.5-0.8b`、`qwen3.5-2b`、`qwen3.5-4b` 等包含 `config.json` 的目录。

## 测试

测试使用 FakeRuntime，不加载模型权重：

```powershell
python -m pip install -r requirements-test.txt
.\scripts\run_tests.bat
```
