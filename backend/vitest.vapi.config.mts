import path from "node:path";
import { fileURLToPath } from "node:url";

import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const directory = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: path.join(directory, "wrangler.vapi.jsonc") },
      miniflare: {
        bindings: {
          VAPI_WEBHOOK_SECRET: "test-vapi-secret",
          VAPI_REGISTRATION_TOOL_NAME: "submit_visitor_registration",
        },
        serviceBindings: {
          CORE: async (request: Request) => {
            const body = await request.json() as Record<string, unknown>;
            const pathname = new URL(request.url).pathname;
            if (pathname === "/internal/vapi/register") {
              return Response.json({ ok: true, received: body });
            }
            if (
              pathname === "/internal/vapi/events" &&
              body.message_type === "status-update" &&
              body.status === "in-progress" &&
              typeof body.provider_event_id === "string"
            ) {
              return Response.json({ ok: true });
            }
            return Response.json({ error: "unexpected core request" }, { status: 422 });
          },
        },
      },
    }),
  ],
  test: {
    include: ["test-vapi/**/*.test.ts"],
  },
});
