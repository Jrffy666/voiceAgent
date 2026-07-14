import { useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { Bot, CircleAlert, Loader2, Send, Sparkles, Square, Trash2, User, WifiOff } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";

import { getMessageText, hasToolPart } from "./chat-utils";

const suggestedQuestions = [
  "本周一共有多少访问车辆？",
  "这个月什么时间段访问最多？",
  "张师傅这个月来了几次？",
];

function roleLabel(role: string): string {
  return role === "user" ? "你" : "门卫助手";
}

export default function GuardAssistant() {
  const [input, setInput] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const agent = useAgent({
    agent: "GuardQueryAgent",
    basePath: "api/guard-agent",
  });
  const {
    messages,
    sendMessage,
    clearHistory,
    status,
    stop,
    error,
    isStreaming,
    isRecovering,
  } = useAgentChat({ agent, cancelOnClientAbort: true });

  const busy = status === "submitted" || status === "streaming" || isStreaming || isRecovering;
  const connectionError = agent.connectionError;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  function submitQuestion(question: string) {
    const normalized = question.trim();
    if (!normalized || busy) {
      return;
    }
    sendMessage({ role: "user", parts: [{ type: "text", text: normalized }] });
    setInput("");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitQuestion(input);
  }

  return (
    <section className="assistantLayout" aria-labelledby="assistant-title">
      <div className="assistantIntro panel">
        <div className="assistantIntroIcon">
          <Sparkles size={22} />
        </div>
        <div>
          <h2 id="assistant-title">用自然语言查询来访数据</h2>
          <p>助手只会调用经过限制的只读统计工具，结果统一按 Asia/Shanghai 时间解释。</p>
        </div>
      </div>

      <div className="suggestedQuestions" aria-label="常用问题">
        {suggestedQuestions.map((question) => (
          <button key={question} type="button" onClick={() => submitQuestion(question)} disabled={busy}>
            {question}
          </button>
        ))}
      </div>

      <div className="chatPanel panel">
        <div className="chatToolbar">
          <div className="chatConnection">
            <span className={connectionError ? "chatConnectionDot error" : "chatConnectionDot"} />
            <span>{connectionError ? "连接异常" : busy ? "正在查询" : "已连接"}</span>
          </div>
          <button
            className="chatClearButton"
            type="button"
            onClick={clearHistory}
            disabled={busy || messages.length === 0}
          >
            <Trash2 size={15} />
            清空对话
          </button>
        </div>

        <div className="chatMessages" aria-live="polite">
          {messages.length === 0 ? (
            <div className="chatEmpty">
              <Bot size={28} />
              <strong>你好，我是门卫查询助手</strong>
              <span>你可以询问访问车辆数量、高峰时段或某位访客的来访次数。</span>
            </div>
          ) : (
            messages.map((message) => {
              const text = getMessageText(message);
              const toolInMessage = hasToolPart(message);
              if (!text && !toolInMessage) {
                return null;
              }
              const fromUser = message.role === "user";
              return (
                <article className={fromUser ? "chatMessage user" : "chatMessage assistant"} key={message.id}>
                  <div className="chatAvatar" aria-hidden="true">
                    {fromUser ? <User size={17} /> : <Bot size={17} />}
                  </div>
                  <div className="chatBubble">
                    <div className="chatRole">{roleLabel(message.role)}</div>
                    {text ? <div className="chatText">{text}</div> : null}
                    {!text && toolInMessage ? (
                      <div className="chatToolStatus">
                        <Loader2 className="spin" size={15} />
                        正在读取统计数据…
                      </div>
                    ) : null}
                  </div>
                </article>
              );
            })
          )}

          {busy ? (
            <div className="chatActivity" role="status">
              <Loader2 className="spin" size={16} />
              {isRecovering ? "正在恢复上一次查询…" : "助手正在分析并查询数据…"}
            </div>
          ) : null}
          {connectionError ? (
            <div className="chatError" role="alert">
              <WifiOff size={16} />
              无法连接门卫助手，请检查网络或 Cloudflare Access 会话。
            </div>
          ) : null}
          {error ? (
            <div className="chatError" role="alert">
              <CircleAlert size={16} />
              查询失败，未生成推测结果。请稍后重试。
            </div>
          ) : null}
          <div ref={messagesEndRef} />
        </div>

        <form className="chatComposer" onSubmit={handleSubmit}>
          <textarea
            aria-label="输入查询问题"
            placeholder="例如：本周访问车辆最多的是哪一天？"
            rows={2}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submitQuestion(input);
              }
            }}
            disabled={Boolean(connectionError)}
          />
          {busy ? (
            <button className="stopButton" type="button" onClick={stop} aria-label="停止生成">
              <Square size={16} fill="currentColor" />
            </button>
          ) : (
            <button className="sendButton" type="submit" disabled={!input.trim() || Boolean(connectionError)}>
              <Send size={17} />
              发送
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
