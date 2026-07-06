import cors from "@fastify/cors";
import Fastify from "fastify";

import { createNotificationSender } from "./adapters/notifications";
import { AiAgentClient } from "./clients/aiAgentClient";
import { config } from "./config";
import { AppDatabase } from "./db/database";
import { Repository } from "./db/repository";
import { registerChatRoutes } from "./routes/chatRoutes";
import { registerQueryRoutes } from "./routes/queryRoutes";
import { corsOrigin, registerSecurity } from "./security";
import { ChatService } from "./services/chatService";
import { retryDueNotifications } from "./services/notificationRetryService";
import { HttpError } from "./utils/httpError";

export function buildServer() {
  const database = new AppDatabase(config.databaseUrl, config.schemaPath, config.databaseTimezone);
  const repository = new Repository(database);
  const aiAgentClient = new AiAgentClient(config.aiAgentUrl, config.aiAgentChatTimeoutMs);
  const notificationSender = createNotificationSender();
  const chatService = new ChatService(repository, aiAgentClient, notificationSender);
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
    const [databaseHealth, aiAgentHealth] = await Promise.all([database.checkReadiness(), aiAgentClient.health()]);
    const ready = databaseHealth.ok && aiAgentHealth.ok;
    return {
      status: ready ? "ok" : "not_ready",
      dependencies: {
        database: {
          type: "postgresql",
          timezone: databaseHealth.timezone,
          schema_ready: databaseHealth.schema_ready,
          missing: databaseHealth.missing,
          error: databaseHealth.error,
        },
        ai_agent: aiAgentHealth,
      },
      config: {
        ai_agent_url: config.aiAgentUrl,
        database_timezone: config.databaseTimezone,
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
    await registerChatRoutes(instance, chatService);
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
    try {
      await retryDueNotifications({
        repository,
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
    if (config.notificationRetryIntervalMs <= 0) {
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
    await database.close();
  });

  return app;
}
