import { HttpError } from "../utils/httpError";

export interface TtsHealth {
  ok: boolean;
  status?: string;
  provider?: string;
  model_loaded?: boolean;
  model_id?: string;
  device?: string;
  dtype?: string;
  allowed_speakers?: string[];
  default_speaker?: string;
  error?: string;
}

export interface TtsSpeechResult {
  ok: boolean;
  provider: string;
  model_id: string;
  speaker: string;
  language: string;
  audio_url: string;
  audio_path?: string;
  filename?: string;
  sample_rate: number;
  duration_sec: number;
  latency_ms: number;
  cached: boolean;
  error?: string;
}

interface TtsServiceResponse {
  ok: boolean;
  provider: string;
  model_id: string;
  speaker: string;
  language: string;
  audio_url: string;
  audio_path?: string;
  filename?: string;
  sample_rate: number;
  duration_sec: number;
  latency_ms: number;
  cached: boolean;
}

export class TtsClient {
  constructor(
    private readonly baseUrl: string,
    private readonly requestTimeoutMs = 180000,
    private readonly defaultSpeaker = "Vivian",
  ) {}

  async health(): Promise<TtsHealth> {
    try {
      const response = await fetch(`${this.baseUrl}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) {
        return {
          ok: false,
          error: `TTS health failed: ${response.status}`,
        };
      }
      const body = (await response.json()) as Omit<TtsHealth, "ok">;
      return {
        ...body,
        ok: body.status === "ok" && body.model_loaded === true,
      };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "TTS health check failed",
      };
    }
  }

  async synthesize(input: {
    text: string;
    speaker?: string | null;
    instruct?: string | null;
  }): Promise<TtsSpeechResult> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/tts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          text: input.text,
          speaker: input.speaker || this.defaultSpeaker,
          instruct: input.instruct ?? undefined,
        }),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      if (isTimeoutError(error)) {
        throw new HttpError(504, `TTS request timed out after ${this.requestTimeoutMs}ms`);
      }
      throw new HttpError(502, `TTS request failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }

    if (!response.ok) {
      const body = await response.text();
      throw new HttpError(502, `TTS request failed: ${response.status} ${body}`);
    }

    const body = (await response.json()) as TtsServiceResponse;
    return {
      ...body,
      audio_url: new URL(body.audio_url, ensureTrailingSlash(this.baseUrl)).toString(),
    };
  }
}

function ensureTrailingSlash(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError" || error.message.toLowerCase().includes("timeout"))
  );
}
