# Data Layer

Production persistence uses Cloudflare D1. The versioned production schema is owned by `data/d1/migrations` and is bound to the Core Worker through `backend/wrangler.jsonc`.

```text
data/
  d1/migrations/       production D1 migrations
  postgres_schema.sql  historical/local PostgreSQL schema
```

The PostgreSQL file and local PostgreSQL scripts are retained only for legacy regression work. They must not be applied to production D1.

## D1 migrations

Create a migration from `backend`:

```powershell
npx.cmd wrangler d1 migrations create voice-agent <migration-name> --config wrangler.jsonc
```

Apply and inspect migrations locally:

```powershell
npm.cmd run d1:migrate:local
npm.cmd run d1:schema:verify:local
npm.cmd run test:d1
```

Production migrations are applied by `.github/workflows/voiceagent-ci-cd.yml` before the Core Worker is deployed. The workflow runs these gates:

```text
existing migration baseline check
  -> D1 Time Travel restore point
  -> pending migrations
  -> required schema verification
  -> Core Worker deployment
```

For the first CI/CD rollout, inspect the remote migration ledger before enabling production deployment:

```powershell
cd backend
npm.cmd run d1:migrations:list:remote
npm.cmd run d1:baseline:check:remote
```

If production tables exist but `0001_initial.sql` is not recorded, stop. Do not apply the migration or manually edit `d1_migrations` without a reviewed baseline plan.

## Migration rules

- Never edit a migration that has been applied to any shared environment.
- Use expand/contract migrations: add compatible structures first, deploy compatible code, and remove old structures in a later release.
- Do not combine destructive schema changes with the code release that first stops using the old schema.
- Worker rollback does not roll back D1 or Queues.
- Treat D1 Time Travel as disaster recovery, not as a routine down migration.

## Production tables

The current D1 migration chain creates:

```text
visitor_sessions
visitor_registrations
conversation_turns
guard_notifications
session_locks
telephony_calls
telephony_events
telephony_turns
vapi_tool_calls
```

## Legacy local PostgreSQL

To run the retained local PostgreSQL regression stack:

```powershell
docker compose -f docker-compose.postgres.yml up -d
cd backend
npm.cmd run db:init
```
