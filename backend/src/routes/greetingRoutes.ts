import type { FastifyInstance } from "fastify";

import { getRandomGreeting, type GreetingMode } from "../domain/greetings";
import { HttpError } from "../utils/httpError";

function parseMode(value: unknown): GreetingMode {
  if (value === undefined) {
    return "voice";
  }
  if (value !== "voice" && value !== "chat") {
    throw new HttpError(400, "`mode` must be either 'voice' or 'chat'");
  }
  return value;
}

export async function registerGreetingRoutes(app: FastifyInstance): Promise<void> {
  app.get<{
    Querystring: {
      mode?: string;
    };
  }>("/api/greeting", async (request) => {
    return getRandomGreeting(parseMode(request.query.mode));
  });
}

