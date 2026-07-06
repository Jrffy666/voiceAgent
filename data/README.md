# Data Layer

This folder owns the PostgreSQL schema for the voice-agent project.

```text
postgres_schema.sql
```

## Files

```text
postgres_schema.sql  PostgreSQL schema
```

## Initialize

From the `backend/` directory, initialize PostgreSQL:

```powershell
npm.cmd run db:init
```

If Docker is not used, start the project-local PostgreSQL instance from the project root:

```powershell
powershell.exe -ExecutionPolicy Bypass -File .\scripts\init_local_postgres.ps1
```

## Tables

### visitor_sessions

One row per visitor handling process.

Purpose:

- Connects multiple conversation turns into one flow.
- Stores current collection status.
- Tracks whether the flow is collecting, completed, cancelled, or failed.
- Keeps the current field snapshot for quick recovery.

### visitor_registrations

One row per completed visitor registration.

Purpose:

- Stores the business result that the guard cares about.
- Requires plate number, target company, phone, visit reason, and entry time.
- Visitor name is optional.

### conversation_turns

One row per user-agent turn.

Purpose:

- Records what the visitor said and what the agent replied.
- Stores extracted fields, rejected fields, missing fields, and raw model output.
- Supports debugging, replay, and regression-test generation.

### guard_notifications

One row per notification attempt sent to the guard.

Purpose:

- Records the notification content and channel.
- Tracks pending, sent, and failed notification states.
- Tracks retry attempts for the backend notification outbox worker.
- Keeps notification failures separate from registration completion.
