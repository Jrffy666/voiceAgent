async function runDevModeChecks(): Promise<void> {
  const { config } = await import("../config");
  config.authMode = "dev";
  config.rateLimitMax = 120;
  config.allowedOrigins = ["http://allowed.local"];
  const { buildServer } = await import("../server");
  const app = buildServer();
  try {
    await app.ready();

    const live = await app.inject({ method: "GET", url: "/live" });
    if (live.statusCode !== 200) {
      throw new Error(`GET /live failed: ${live.statusCode} ${live.body}`);
    }

    const missingMessage = await app.inject({ method: "POST", url: "/api/chat", payload: {} });
    if (missingMessage.statusCode !== 400) {
      throw new Error(`Missing user_message should return 400, got ${missingMessage.statusCode}`);
    }

    const greeting = await app.inject({ method: "GET", url: "/api/greeting?mode=voice" });
    if (greeting.statusCode !== 200) {
      throw new Error(`GET /api/greeting failed: ${greeting.statusCode} ${greeting.body}`);
    }
    const greetingBody = JSON.parse(greeting.body) as { greeting?: string; mode?: string };
    if (greetingBody.mode !== "voice" || typeof greetingBody.greeting !== "string" || greetingBody.greeting.length < 8) {
      throw new Error(`Unexpected greeting body: ${greeting.body}`);
    }

    const invalidGreetingMode = await app.inject({ method: "GET", url: "/api/greeting?mode=robot" });
    if (invalidGreetingMode.statusCode !== 400) {
      throw new Error(`Invalid greeting mode should return 400, got ${invalidGreetingMode.statusCode}`);
    }

    const badSession = await app.inject({
      method: "POST",
      url: "/api/chat",
      payload: {
        session_id: "not-a-uuid",
        user_message: "hello",
      },
    });
    if (badSession.statusCode !== 400) {
      throw new Error(`Invalid session_id should return 400, got ${badSession.statusCode}`);
    }

    const tooLong = await app.inject({
      method: "POST",
      url: "/api/chat",
      payload: {
        user_message: "x".repeat(1001),
      },
    });
    if (tooLong.statusCode !== 400) {
      throw new Error(`Too-long user_message should return 400, got ${tooLong.statusCode}`);
    }

    const missingModelId = await app.inject({
      method: "POST",
      url: "/api/model",
      payload: {},
    });
    if (missingModelId.statusCode !== 400) {
      throw new Error(`Missing model_id should return 400, got ${missingModelId.statusCode}`);
    }

    const allowedCors = await app.inject({
      method: "OPTIONS",
      url: "/api/chat",
      headers: {
        origin: "http://allowed.local",
        "access-control-request-method": "POST",
      },
    });
    if (allowedCors.headers["access-control-allow-origin"] !== "http://allowed.local") {
      throw new Error("Allowed CORS origin was not echoed");
    }

    const blockedCors = await app.inject({
      method: "OPTIONS",
      url: "/api/chat",
      headers: {
        origin: "http://blocked.local",
        "access-control-request-method": "POST",
      },
    });
    if (blockedCors.headers["access-control-allow-origin"]) {
      throw new Error("Blocked CORS origin should not receive access-control-allow-origin");
    }

    const invalidRegistrationLimit = await app.inject({
      method: "GET",
      url: "/api/registrations?plate_number=%E6%B2%AAA12345&phone=13800001234&limit=0",
    });
    if (invalidRegistrationLimit.statusCode !== 400) {
      throw new Error(`Invalid registration limit should return 400, got ${invalidRegistrationLimit.statusCode}`);
    }
  } finally {
    await app.close();
  }
}

async function runApiKeyChecks(): Promise<void> {
  const { config } = await import("../config");
  config.authMode = "api_key";
  config.backendApiKey = "test-secret";
  config.rateLimitMax = 120;
  const { buildServer } = await import("../server");
  const app = buildServer();
  try {
    await app.ready();

    const live = await app.inject({ method: "GET", url: "/live" });
    if (live.statusCode !== 200) {
      throw new Error(`GET /live should remain public, got ${live.statusCode}`);
    }

    const unauthorized = await app.inject({
      method: "POST",
      url: "/api/chat",
      payload: {
        user_message: "hello",
      },
    });
    if (unauthorized.statusCode !== 401) {
      throw new Error(`Missing API key should return 401, got ${unauthorized.statusCode}`);
    }

    const authorizedBadRequest = await app.inject({
      method: "POST",
      url: "/api/chat",
      headers: {
        "x-api-key": "test-secret",
      },
      payload: {
        user_message: "x".repeat(1001),
      },
    });
    if (authorizedBadRequest.statusCode !== 400) {
      throw new Error(`Authorized invalid payload should return 400, got ${authorizedBadRequest.statusCode}`);
    }
  } finally {
    await app.close();
  }
}

async function runRateLimitChecks(): Promise<void> {
  const { config } = await import("../config");
  config.authMode = "dev";
  config.rateLimitMax = 2;
  config.rateLimitWindow = "1 minute";
  const { buildServer } = await import("../server");
  const app = buildServer();
  try {
    await app.ready();

    for (let index = 0; index < 2; index += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/api/chat",
        payload: {},
      });
      if (response.statusCode !== 400) {
        throw new Error(`Expected validation response before rate limit, got ${response.statusCode}`);
      }
    }

    const limited = await app.inject({
      method: "POST",
      url: "/api/chat",
      payload: {},
    });
    if (limited.statusCode !== 429) {
      throw new Error(`Expected rate limit 429, got ${limited.statusCode}`);
    }
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  await runDevModeChecks();
  await runApiKeyChecks();
  await runRateLimitChecks();
  console.log("backend route smoke test passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
