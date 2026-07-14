import type { JWTPayload } from "jose";

const maxActorLength = 200;

export class GuardIdentityError extends Error {
  constructor() {
    super("A user identity is required for the guard assistant");
    this.name = "GuardIdentityError";
  }
}

function normalizeIdentityValue(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, maxLength);
  return normalized || null;
}

export function guardActorFromIdentity(identity: JWTPayload): string {
  const subject = normalizeIdentityValue(identity.sub, maxActorLength - 4);
  if (subject) {
    return `sub:${subject}`;
  }

  const email = normalizeIdentityValue(identity.email, maxActorLength - 6)?.toLowerCase();
  if (email) {
    return `email:${email}`;
  }

  throw new GuardIdentityError();
}

export async function guardAgentInstanceName(actor: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(actor));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `guard-${hex}`;
}

export function isGuardAgentPath(pathname: string): boolean {
  return pathname === "/api/guard-agent";
}

export function prepareGuardAgentRequest(request: Request, instanceName: string): Request {
  const url = new URL(request.url);
  url.pathname = `/agents/guard-query-agent/${encodeURIComponent(instanceName)}`;
  const headers = new Headers(request.headers);
  for (const name of [
    "authorization",
    "cf-access-jwt-assertion",
    "cookie",
    "x-api-key",
    "x-guard-actor",
    "x-voiceagent-access-email",
    "x-voiceagent-access-subject",
  ]) {
    headers.delete(name);
  }
  const init: RequestInit = {
    method: request.method,
    headers,
    redirect: request.redirect,
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }
  return new Request(url, init);
}
