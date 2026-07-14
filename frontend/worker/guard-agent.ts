import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import { convertToModelMessages, stepCountIs, streamText, type StreamTextOnFinishCallback, type ToolSet } from "ai";
import { createWorkersAI } from "workers-ai-provider";

import {
  GuardAgentConfigurationError,
  guardSystemPrompt,
  qwenApiKey,
  qwenBaseUrl,
  requiredSetting,
} from "./guard-policy";
import { createGuardTools } from "./guard-tools";

export { GuardAgentConfigurationError, guardSystemPrompt } from "./guard-policy";

export type GuardAgentProps = {
  actor: string;
};

export function createGuardLanguageModel(env: Env) {
  const provider = requiredSetting(env.LLM_PROVIDER, "LLM_PROVIDER");
  if (provider === "qwen_api") {
    const qwen = createOpenAICompatible({
      name: "personal-qwen",
      baseURL: qwenBaseUrl(env.QWEN_BASE_URL),
      apiKey: qwenApiKey(env.QWEN_API_KEY),
    });
    return qwen.chatModel(requiredSetting(env.QWEN_MODEL, "QWEN_MODEL"));
  }
  if (provider === "workers_ai") {
    const workersAI = createWorkersAI({ binding: env.AI });
    return workersAI(requiredSetting(env.WORKERS_AI_MODEL, "WORKERS_AI_MODEL"));
  }
  throw new GuardAgentConfigurationError("LLM_PROVIDER must be qwen_api or workers_ai");
}

export class GuardQueryAgent extends AIChatAgent<Env, unknown, GuardAgentProps> {
  maxPersistedMessages = 100;
  messageConcurrency = "queue" as const;

  private actor?: string;

  override onStart(props?: GuardAgentProps): void {
    const actor = props?.actor?.trim();
    if (!actor || actor.length > 200) {
      throw new GuardAgentConfigurationError("Guard agent actor is missing or invalid");
    }
    this.actor = actor;
  }

  override async onChatMessage(
    onFinish: StreamTextOnFinishCallback<ToolSet>,
    options?: OnChatMessageOptions,
  ): Promise<Response> {
    if (!this.actor) {
      throw new GuardAgentConfigurationError("Guard agent identity was not initialized");
    }

    const tools: ToolSet = createGuardTools({ api: this.env.API, actor: this.actor });
    const result = streamText({
      model: createGuardLanguageModel(this.env),
      system: guardSystemPrompt(),
      messages: await convertToModelMessages(this.messages),
      tools,
      stopWhen: stepCountIs(5),
      abortSignal: options?.abortSignal,
      onFinish,
    });

    return result.toUIMessageStreamResponse();
  }
}
