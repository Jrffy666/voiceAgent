import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { config } from "./config";
import { HttpError } from "./utils/httpError";

function isPublicPath(url: string): boolean {
  const path = url.split("?")[0];
  return path === "/live" || path === "/ready" || path === "/health";
}

function extractApiKey(request: FastifyRequest): string | null {
  const apiKeyHeader = request.headers["x-api-key"];
  if (typeof apiKeyHeader === "string" && apiKeyHeader.trim()) {
    return apiKeyHeader.trim();
  }

  const authorization = request.headers.authorization;
  if (typeof authorization === "string") {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  return null;
}

async function requireApiKey(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (isPublicPath(request.url) || request.method === "OPTIONS") {
    return;
  }
  if (config.authMode === "dev") {
    return;
  }
  if (config.authMode !== "api_key") {
    throw new HttpError(500, `Unsupported AUTH_MODE: ${config.authMode}`);
  }
  if (!config.backendApiKey) {
    throw new HttpError(500, "BACKEND_API_KEY is required when AUTH_MODE=api_key");
  }

  const provided = extractApiKey(request);
  if (provided !== config.backendApiKey) {
    reply.status(401).send({ error: "Unauthorized" });
  }
}

export function corsOrigin(origin: string | undefined, callback: (error: Error | null, allow: boolean) => void): void {
  if (!origin) {
    callback(null, true);
    return;
  }
  if (config.allowedOrigins.includes("*") || config.allowedOrigins.includes(origin)) {
    callback(null, true);
    return;
  }
  callback(null, false);
}

export function registerSecurity(app: FastifyInstance): void {
  app.register(rateLimit, {
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindow,
    allowList: (request) => isPublicPath(request.url),
  });
  app.addHook("preHandler", requireApiKey);
}
