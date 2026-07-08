import cors from "@fastify/cors";
import Fastify from "fastify";

import { createNotificationSender } from "./adapters/notifications";
import { AiAgentClient } from "./clients/aiAgentClient";
import { TtsClient } from "./clients/ttsClient";
import { config } from "./config";
import { AppDatabase } from "./db/database";
import { MemoryRepository } from "./db/memoryRepository";
import { Repository } from "./db/repository";
import { registerChatRoutes } from "./routes/chatRoutes";
import { registerGreetingRoutes } from "./routes/greetingRoutes";
import { registerModelRoutes } from "./routes/modelRoutes";
import { registerQueryRoutes } from "./routes/queryRoutes";
import { corsOrigin, registerSecurity } from "./security";
import { ChatService } from "./services/chatService";
import { retryDueNotifications } from "./services/notificationRetryService";
import { HttpError } from "./utils/httpError";

export function buildServer() {
  const useMemoryPersistence = config.persistenceMode === "memory";
  const database = useMemoryPersistence ? null : new AppDatabase(config.databaseUrl, config.schemaPath, config.databaseTimezone);
  const postgresRepository = database ? new Repository(database) : null;
  const repository = postgresRepository ?? new MemoryRepository();
  const aiAgentClient = new AiAgentClient(config.aiAgentUrl, config.aiAgentChatTimeoutMs);
  const ttsClient = config.ttsEnabled
    ? new TtsClient(config.ttsServiceUrl, config.ttsRequestTimeoutMs, config.ttsDefaultSpeaker)
    : null;
  const notificationSender = createNotificationSender();
  const chatService = new ChatService(repository, aiAgentClient, notificationSender, ttsClient, {
    enabled: config.ttsEnabled,
    defaultSpeaker: config.ttsDefaultSpeaker,
    defaultInstruct: config.ttsDefaultInstruct,
  });
  let notificationRetryInterval: NodeJS.Timeout | null = null;
  let notificationRetryStartupTimer: NodeJS.Timeout | null = null;

  const app = Fastify({
    logger: true,
    bodyLimit: 16 * 1024,
  });

  app.register(cors, {
    origin: corsOrigin,
  });
  registerSecurity(app);

  app.get("/live", async () => {
    return {
      status: "ok",
    };
  });

  async function readiness() {
    const [databaseHealth, aiAgentHealth, ttsHealth] = await Promise.all([
      database
        ? database.checkReadiness()
        : Promise.resolve({
            ok: true,
            timezone: config.databaseTimezone,
            schema_ready: true,
            missing: [],
            error: undefined,
          }),
      aiAgentClient.health(),
      ttsClient
        ? ttsClient.health()
        : Promise.resolve({
            ok: false,
            status: "disabled",
          }),
    ]);
    const ready = databaseHealth.ok && aiAgentHealth.ok;
    return {
      status: ready ? "ok" : "not_ready",
      dependencies: {
        database: {
          type: useMemoryPersistence ? "memory" : "postgresql",
          timezone: databaseHealth.timezone,
          schema_ready: databaseHealth.schema_ready,
          missing: databaseHealth.missing,
          error: databaseHealth.error,
        },
        ai_agent: aiAgentHealth,
        tts: ttsHealth,
      },
      config: {
        ai_agent_url: config.aiAgentUrl,
        tts_enabled: config.ttsEnabled,
        tts_service_url: config.ttsServiceUrl,
        tts_default_speaker: config.ttsDefaultSpeaker,
        database_timezone: config.databaseTimezone,
        persistence_mode: config.persistenceMode,
        notification_channel: config.notificationChannel,
        notification_retry_interval_ms: config.notificationRetryIntervalMs,
      },
    };
  }

  app.get("/ready", async (_request, reply) => {
    const body = await readiness();
    if (body.status !== "ok") {
      reply.status(503);
    }
    return body;
  });

  app.get("/health", async (_request, reply) => {
    const body = await readiness();
    if (body.status !== "ok") {
      reply.status(503);
    }
    return body;
  });

  app.register(async (instance) => {
    await registerGreetingRoutes(instance);
    await registerChatRoutes(instance, chatService);
    await registerModelRoutes(instance, aiAgentClient);
    await registerQueryRoutes(instance, repository);
  });

  app.setErrorHandler((error: unknown, _request, reply) => {
    if (error instanceof HttpError) {
      reply.status(error.statusCode).send({
        error: error.message,
      });
      return;
    }

    const statusCode =
      typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    const message = error instanceof Error ? error.message : "Internal Server Error";
    reply.status(statusCode).send({
      error: message,
    });
  });

  async function retryNotifications() {
    if (!postgresRepository) {
      return;
    }
    try {
      await retryDueNotifications({
        repository: postgresRepository,
        notificationSender,
        limit: config.notificationRetryBatchSize,
        retryDelaySeconds: config.notificationRetryDelaySeconds,
        logger: app.log,
      });
    } catch (error) {
      app.log.error(
        {
          error: error instanceof Error ? error.message : String(error),
        },
        "notification retry batch failed",
      );
    }
  }

  app.addHook("onReady", async () => {
    if (!postgresRepository || config.notificationRetryIntervalMs <= 0) {
      return;
    }
    notificationRetryInterval = setInterval(() => {
      void retryNotifications();
    }, config.notificationRetryIntervalMs);
    notificationRetryInterval.unref();

    notificationRetryStartupTimer = setTimeout(() => {
      void retryNotifications();
    }, Math.min(config.notificationRetryIntervalMs, 5000));
    notificationRetryStartupTimer.unref();
  });

  app.addHook("onClose", async () => {
    if (notificationRetryInterval) {
      clearInterval(notificationRetryInterval);
    }
    if (notificationRetryStartupTimer) {
      clearTimeout(notificationRetryStartupTimer);
    }
    await database?.close();
  });

  return app;
}
