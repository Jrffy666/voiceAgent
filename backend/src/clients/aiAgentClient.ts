import type {
  AiAgentChatRequest,
  AiAgentChatResponse,
  AiAgentModelInfo,
  AiAgentModelsResponse,
  AiAgentSwitchModelResponse,
} from "../types";
import { HttpError } from "../utils/httpError";

export interface AiAgentHealth {
  ok: boolean;
  status?: string;
  model_loaded?: boolean;
  model_device?: string | null;
  model_id?: string | null;
  error?: string;
}

export class AiAgentClient {
  constructor(
    private readonly baseUrl: string,
    private readonly chatTimeoutMs = 180000,
    private readonly accessHeaders: Readonly<Record<string, string>> = {},
  ) {}

  async health(): Promise<AiAgentHealth> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        headers: this.accessHeaders,
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) {
        return {
          ok: false,
          error: `AI Agent health failed: ${response.status}`,
        };
      }
      const body = (await response.json()) as {
        status?: string;
        model_loaded?: boolean;
        model_device?: string | null;
        model_id?: string | null;
      };
      return {
        ok: body.status === "ok" && body.model_loaded === true,
        status: body.status,
        model_loaded: body.model_loaded,
        model_device: body.model_device,
        model_id: body.model_id,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "AI Agent health check failed",
      };
    }
  }

  async chat(payload: AiAgentChatRequest): Promise<AiAgentChatResponse> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat`, {
        method: "POST",
        headers: {
          ...this.accessHeaders,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.chatTimeoutMs),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new HttpError(504, `AI Agent request timed out after ${this.chatTimeoutMs}ms`);
      }
      throw new HttpError(502, `AI Agent request failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new HttpError(503, `AI Agent is busy: ${body}`);
      }
      if (response.status === 503) {
        throw new HttpError(503, `AI Agent is unavailable: ${body}`);
      }
      throw new HttpError(502, `AI Agent request failed: ${response.status} ${body}`);
    }

    return (await response.json()) as AiAgentChatResponse;
  }

  async listModels(): Promise<AiAgentModelsResponse> {
    return this.fetchJson<AiAgentModelsResponse>("/models", "list AI Agent models");
  }

  async getCurrentModel(): Promise<AiAgentModelInfo> {
    return this.fetchJson<AiAgentModelInfo>("/model", "get current AI Agent model");
  }

  async switchModel(modelId: string): Promise<AiAgentSwitchModelResponse> {
    return this.fetchJson<AiAgentSwitchModelResponse>("/model", "switch AI Agent model", {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        model_id: modelId,
      }),
      signal: AbortSignal.timeout(this.chatTimeoutMs),
    });
  }

  private async fetchJson<T>(path: string, action: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        signal: AbortSignal.timeout(5000),
        ...init,
        headers: this.mergeHeaders(init.headers),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new HttpError(504, `AI Agent ${action} timed out`);
      }
      throw new HttpError(502, `AI Agent ${action} failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }

    if (!response.ok) {
      const body = await response.text();
      if (response.status === 429) {
        throw new HttpError(503, `AI Agent is busy: ${body}`);
      }
      if (response.status === 503) {
        throw new HttpError(503, `AI Agent is unavailable: ${body}`);
      }
      throw new HttpError(502, `AI Agent ${action} failed: ${response.status} ${body}`);
    }

    return (await response.json()) as T;
  }

  private mergeHeaders(headers?: HeadersInit): Headers {
    const merged = new Headers(this.accessHeaders);
    new Headers(headers).forEach((value, key) => merged.set(key, value));
    return merged;
  }
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError" || error.message.toLowerCase().includes("timeout"))
  );
}
