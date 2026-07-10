import type { FastifyInstance } from "fastify";

import type { ChatService } from "../services/chatService";
import type { ApiChatRequestBody } from "../types";

const chatBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["user_message"],
  properties: {
    session_id: {
      type: "string",
      pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    },
    user_message: {
      type: "string",
      minLength: 1,
      maxLength: 1000,
    },
    channel: {
      type: "string",
      enum: ["chat", "voice", "telephony"],
    },
    max_new_tokens: {
      type: "integer",
      minimum: 32,
      maximum: 768,
    },
  },
} as const;

export async function registerChatRoutes(app: FastifyInstance, chatService: ChatService): Promise<void> {
  app.post<{ Body: ApiChatRequestBody }>("/api/chat", { schema: { body: chatBodySchema } }, async (request) => {
    return chatService.handleChat(request.body ?? {});
  });
}
