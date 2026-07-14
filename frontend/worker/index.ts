import { routeAgentRequest } from "agents";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";

import {
  GuardIdentityError,
  guardActorFromIdentity,
  guardAgentInstanceName,
  isGuardAgentPath,
  prepareGuardAgentRequest,
} from "./guard-identity";

export { GuardQueryAgent } from "./guard-agent";

interface BackendRoute {
  method: "GET" | "HEAD" | "POST";
  path: RegExp;
}

type AccessAuthenticationFailure =
  | "audience_mismatch"
  | "claim_invalid"
  | "issuer_mismatch"
  | "jwks_unavailable"
  | "signing_key_not_found"
  | "signature_invalid"
  | "token_expired"
  | "token_invalid"
  | "token_missing";

class WorkerConfigurationError extends Error {}
class AccessAuthenticationError extends Error {
  constructor(readonly reason: AccessAuthenticationFailure) {
    super("Cloudflare Access token is invalid");
    this.name = "AccessAuthenticationError";
  }
}

const accessJwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

const backendRoutes: BackendRoute[] = [
  { method: "GET", path: /^\/(?:health|ready|live)$/ },
  { method: "HEAD", path: /^\/(?:health|ready|live)$/ },
  { method: "GET", path: /^\/api\/registrations$/ },
  { method: "GET", path: /^\/api\/sessions$/ },
  { method: "GET", path: /^\/api\/sessions\/[^/]+$/ },
  { method: "GET", path: /^\/api\/notifications$/ },
];

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'none'",
  "connect-src 'self'",
  "font-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "manifest-src 'self'",
  "media-src 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "worker-src 'self' blob:",
].join("; ");

function requiredEnv(value: string | undefined, name: string): string {
  const normalized = value?.trim();
  if (!normalized) {
    throw new WorkerConfigurationError(`${name} is not configured`);
  }
  return normalized;
}

function isLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function canBypassAccess(requestUrl: URL, env: Env): boolean {
  return isLocalHostname(requestUrl.hostname) && env.DEV_AUTH_BYPASS.toLowerCase() === "true";
}

function normalizeAccessIssuer(value: string): string {
  try {
    const candidate = value.includes("://") ? value : `https://${value}`;
    const issuer = new URL(candidate);
    if (issuer.protocol !== "https:") {
      throw new Error("Access issuer must use HTTPS");
    }
    if (issuer.username || issuer.password || issuer.pathname !== "/" || issuer.search || issuer.hash) {
      throw new Error("Access issuer must be an origin without a path");
    }
    return issuer.origin;
  } catch {
    throw new WorkerConfigurationError("ACCESS_TEAM_DOMAIN must be a valid HTTPS origin");
  }
}

function getAccessJwks(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  const existing = accessJwks.get(issuer);
  if (existing) {
    return existing;
  }
  const created = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  accessJwks.set(issuer, created);
  return created;
}

function classifyAccessFailure(error: unknown): AccessAuthenticationFailure {
  if (error instanceof errors.JWTExpired) {
    return "token_expired";
  }
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === "aud") {
      return "audience_mismatch";
    }
    if (error.claim === "iss") {
      return "issuer_mismatch";
    }
    return "claim_invalid";
  }
  if (error instanceof errors.JWSSignatureVerificationFailed) {
    return "signature_invalid";
  }
  if (error instanceof errors.JWKSNoMatchingKey) {
    return "signing_key_not_found";
  }
  if (
    error instanceof errors.JWKSInvalid ||
    error instanceof errors.JWKSMultipleMatchingKeys ||
    error instanceof errors.JWKSTimeout
  ) {
    return "jwks_unavailable";
  }
  return "token_invalid";
}

async function authenticateAccess(request: Request, env: Env): Promise<JWTPayload> {
  const requestUrl = new URL(request.url);
  if (canBypassAccess(requestUrl, env)) {
    return { sub: "local-development" };
  }

  const issuer = normalizeAccessIssuer(requiredEnv(env.ACCESS_TEAM_DOMAIN, "ACCESS_TEAM_DOMAIN"));
  const audience = requiredEnv(env.ACCESS_AUD, "ACCESS_AUD");
  const token = request.headers.get("Cf-Access-Jwt-Assertion")?.trim();
  if (!token) {
    throw new AccessAuthenticationError("token_missing");
  }

  try {
    const result = await jwtVerify(token, getAccessJwks(issuer), {
      algorithms: ["RS256"],
      audience,
      issuer,
    });
    // Cloudflare application JWTs authenticated with a Service Token use an
    // empty `sub`. Signature, issuer, and audience verification above are the
    // authorization boundary; identity headers remain optional downstream.
    return result.payload;
  } catch (error) {
    throw new AccessAuthenticationError(classifyAccessFailure(error));
  }
}

function applyCommonSecurityHeaders(headers: Headers, requestUrl: URL): void {
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), geolocation=(), microphone=()");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  if (requestUrl.protocol === "https:") {
    headers.set("Strict-Transport-Security", "max-age=31536000");
  }
}

function jsonError(requestUrl: URL, status: number, code: string, message: string): Response {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  applyCommonSecurityHeaders(headers, requestUrl);
  if (status === 401) {
    headers.set("WWW-Authenticate", 'Bearer realm="Cloudflare Access"');
  }
  return new Response(JSON.stringify({ error: code, message }), { status, headers });
}

function isBackendPath(pathname: string): boolean {
  return (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/health" ||
    pathname === "/ready" ||
    pathname === "/live"
  );
}

function isAllowedBackendRoute(method: string, pathname: string): boolean {
  return backendRoutes.some((route) => route.method === method && route.path.test(pathname));
}

function safeIdentityHeader(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const safe = value.replace(/[^\x20-\x7e]/g, "").slice(0, 256).trim();
  return safe || null;
}

function buildUpstreamHeaders(request: Request, identity: JWTPayload): Headers {
  const headers = new Headers(request.headers);
  for (const name of [
    "authorization",
    "cf-access-jwt-assertion",
    "content-length",
    "cookie",
    "host",
    "origin",
    "referer",
    "x-api-key",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-voiceagent-access-email",
    "x-voiceagent-access-subject",
  ]) {
    headers.delete(name);
  }

  const subject = safeIdentityHeader(identity.sub);
  const email = safeIdentityHeader(identity.email);
  if (subject) {
    headers.set("X-VoiceAgent-Access-Subject", subject);
  }
  if (email) {
    headers.set("X-VoiceAgent-Access-Email", email);
  }
  const clientIp = request.headers.get("CF-Connecting-IP");
  if (clientIp) {
    headers.set("X-Forwarded-For", clientIp);
  }
  headers.set("X-Forwarded-Host", new URL(request.url).host);
  headers.set("X-Forwarded-Proto", "https");
  return headers;
}

async function proxyBackend(request: Request, env: Env, identity: JWTPayload): Promise<Response> {
  const requestUrl = new URL(request.url);
  const method = request.method.toUpperCase();
  if (!isAllowedBackendRoute(method, requestUrl.pathname)) {
    return jsonError(requestUrl, 404, "route_not_found", "The API route is not exposed by the edge proxy");
  }

  const upstreamUrl = new URL(`${requestUrl.pathname}${requestUrl.search}`, "https://voice-agent-api.internal");
  const init: RequestInit = {
    headers: buildUpstreamHeaders(request, identity),
    method,
    redirect: "manual",
  };
  if (method !== "GET" && method !== "HEAD") {
    init.body = request.body;
  }

  let upstream: Response;
  try {
    upstream = await env.API.fetch(new Request(upstreamUrl, init));
  } catch {
    return jsonError(requestUrl, 502, "backend_unavailable", "The backend could not be reached");
  }

  const headers = new Headers(upstream.headers);
  for (const name of [
    "access-control-allow-credentials",
    "access-control-allow-headers",
    "access-control-allow-methods",
    "access-control-allow-origin",
    "server",
    "set-cookie",
  ]) {
    headers.delete(name);
  }
  headers.set("Cache-Control", "no-store");
  applyCommonSecurityHeaders(headers, requestUrl);
  return new Response(upstream.body, {
    headers,
    status: upstream.status,
    statusText: upstream.statusText,
  });
}

async function proxyGuardAgent(request: Request, env: Env, identity: JWTPayload): Promise<Response> {
  const actor = guardActorFromIdentity(identity);
  const instanceName = await guardAgentInstanceName(actor);
  const response = await routeAgentRequest(prepareGuardAgentRequest(request, instanceName), env, {
    locationHint: "apac",
    props: { actor },
  });
  if (!response) {
    throw new Error("GuardQueryAgent route did not resolve");
  }
  return response;
}

async function serveApplication(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonError(requestUrl, 405, "method_not_allowed", "Only GET and HEAD are allowed for static routes");
  }

  const asset = await env.ASSETS.fetch(request);
  const headers = new Headers(asset.headers);
  applyCommonSecurityHeaders(headers, requestUrl);

  const contentType = headers.get("Content-Type") ?? "";
  if (contentType.toLowerCase().includes("text/html")) {
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Security-Policy", contentSecurityPolicy);
  }

  return new Response(request.method === "HEAD" ? null : asset.body, {
    headers,
    status: asset.status,
    statusText: asset.statusText,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const requestUrl = new URL(request.url);
    let identity: JWTPayload;
    try {
      identity = await authenticateAccess(request, env);
    } catch (error) {
      if (error instanceof WorkerConfigurationError) {
        return jsonError(requestUrl, 503, "access_not_configured", error.message);
      }
      const response = jsonError(
        requestUrl,
        401,
        "access_denied",
        "A valid Cloudflare Access session is required",
      );
      if (error instanceof AccessAuthenticationError) {
        response.headers.set("X-VoiceAgent-Access-Failure", error.reason);
      }
      return response;
    }

    if (isGuardAgentPath(requestUrl.pathname)) {
      try {
        return await proxyGuardAgent(request, env, identity);
      } catch (error) {
        if (error instanceof GuardIdentityError) {
          return jsonError(requestUrl, 401, "guard_identity_missing", error.message);
        }
        console.error(
          JSON.stringify({
            event: "guard_agent_route_failed",
            error: error instanceof Error ? error.message : "unknown",
          }),
        );
        return jsonError(requestUrl, 503, "guard_agent_unavailable", "The guard assistant is temporarily unavailable");
      }
    }
    if (isBackendPath(requestUrl.pathname)) {
      return proxyBackend(request, env, identity);
    }
    return serveApplication(request, env);
  },
};
