import type { FastifyInstance } from "fastify";

import type {
  ConversationTurnRow,
  GuardNotificationRow,
  VisitorFields,
  VisitorRegistrationRow,
  VisitorSessionRow,
} from "../types";
import { HttpError } from "../utils/httpError";
import { parseJson } from "../utils/json";

interface QueryRepository {
  getSession(sessionId: string): Promise<VisitorSessionRow | null>;
  getSessionFields(session: VisitorSessionRow): VisitorFields;
  listSessions(limit?: number): Promise<VisitorSessionRow[]>;
  listConversationTurns(sessionId: string): Promise<ConversationTurnRow[]>;
  getRegistrationBySession(sessionId: string): Promise<VisitorRegistrationRow | null>;
  listNotificationsBySession(sessionId: string): Promise<GuardNotificationRow[]>;
  listRegistrations(options?: {
    limit?: number;
    plateNumber?: string;
    phone?: string;
  }): Promise<VisitorRegistrationRow[]>;
  listNotifications(limit?: number): Promise<GuardNotificationRow[]>;
}

function parseLimit(value: unknown): number {
  if (value === undefined) {
    return 50;
  }
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new HttpError(400, "`limit` must be an integer from 1 to 200");
  }
  return limit;
}

function parseOptionalString(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new HttpError(400, "Query parameters must be strings");
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function serializeSession(repository: QueryRepository, session: VisitorSessionRow) {
  return {
    ...session,
    current_fields: repository.getSessionFields(session),
  };
}

export async function registerQueryRoutes(app: FastifyInstance, repository: QueryRepository): Promise<void> {
  app.get("/api/sessions", async () => {
    return {
      sessions: (await repository.listSessions()).map((session) => serializeSession(repository, session)),
    };
  });

  app.get<{ Params: { sessionId: string } }>("/api/sessions/:sessionId", async (request) => {
    const session = await repository.getSession(request.params.sessionId);
    if (!session) {
      throw new HttpError(404, `Session not found: ${request.params.sessionId}`);
    }

    return {
      session: serializeSession(repository, session),
      turns: (await repository.listConversationTurns(session.session_id)).map((turn) => ({
        ...turn,
        fields_snapshot: parseJson(turn.fields_snapshot_json, {}),
        missing_fields: parseJson(turn.missing_fields_json, []),
        field_confidence: parseJson(turn.field_confidence_json, {}),
        rejected_fields: parseJson(turn.rejected_fields_json, {}),
      })),
      registration: await repository.getRegistrationBySession(session.session_id),
      notifications: await repository.listNotificationsBySession(session.session_id),
    };
  });

  app.get<{
    Querystring: {
      plate_number?: string;
      phone?: string;
      limit?: string;
    };
  }>("/api/registrations", async (request) => {
    return {
      registrations: await repository.listRegistrations({
        plateNumber: parseOptionalString(request.query.plate_number),
        phone: parseOptionalString(request.query.phone),
        limit: parseLimit(request.query.limit),
      }),
    };
  });

  app.get("/api/notifications", async () => {
    return {
      notifications: await repository.listNotifications(),
    };
  });
}
