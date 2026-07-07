import type { FastifyInstance } from "fastify";

import type { AiAgentClient } from "../clients/aiAgentClient";

const switchModelBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["model_id"],
  properties: {
    model_id: {
      type: "string",
      minLength: 1,
      maxLength: 120,
    },
  },
} as const;

export async function registerModelRoutes(app: FastifyInstance, aiAgentClient: AiAgentClient): Promise<void> {
  app.get("/api/models", async () => {
    return aiAgentClient.listModels();
  });

  app.get("/api/model", async () => {
    return aiAgentClient.getCurrentModel();
  });

  app.post<{ Body: { model_id: string } }>("/api/model", { schema: { body: switchModelBodySchema } }, async (request) => {
    return aiAgentClient.switchModel(request.body.model_id.trim());
  });
}
