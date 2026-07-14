import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const backendDirectory = path.resolve(scriptDirectory, "..");
const wranglerEntry = path.join(backendDirectory, "node_modules", "wrangler", "bin", "wrangler.js");

export const initialTables = [
  "conversation_turns",
  "guard_notifications",
  "session_locks",
  "telephony_calls",
  "telephony_events",
  "telephony_turns",
  "visitor_registrations",
  "visitor_sessions",
];

export const requiredTables = [...initialTables, "vapi_tool_calls", "guard_agent_query_audit"];
export const requiredMigrations = [
  "0001_initial.sql",
  "0002_vapi_integration.sql",
  "0003_guard_query_analytics.sql",
];
export const requiredIndexes = [
  "idx_guard_agent_query_audit_actor_time",
  "idx_guard_agent_query_audit_created_at",
  "idx_registrations_company_entry_time",
  "idx_registrations_entry_time",
  "idx_registrations_name_entry_time",
];

function normalizedMigrationName(value) {
  return String(value).replaceAll("\\", "/").split("/").at(-1);
}

export function extractRows(payload) {
  const executions = Array.isArray(payload) ? payload : [payload];
  return executions.flatMap((execution) => Array.isArray(execution?.results) ? execution.results : []);
}

function setFromRows(rows) {
  return new Set(
    rows
      .map((row) => row?.name)
      .filter((name) => typeof name === "string" && name.length > 0),
  );
}

export function validateBaseline(tableNames, migrationNames) {
  const tables = new Set(tableNames);
  const migrations = new Set([...migrationNames].map(normalizedMigrationName));
  const errors = [];

  const initialPresent = initialTables.filter((name) => tables.has(name));
  const initialMigrationApplied = migrations.has(requiredMigrations[0]);
  if (initialPresent.length > 0 && initialPresent.length !== initialTables.length) {
    errors.push(
      `D1 contains a partial initial schema (${initialPresent.length}/${initialTables.length} required tables)`,
    );
  }
  if (initialPresent.length > 0 && !initialMigrationApplied) {
    errors.push("initial tables exist but 0001_initial.sql is not recorded in d1_migrations");
  }
  if (initialMigrationApplied && initialPresent.length !== initialTables.length) {
    errors.push("0001_initial.sql is recorded but one or more initial tables are missing");
  }

  const vapiTablePresent = tables.has("vapi_tool_calls");
  const vapiMigrationApplied = migrations.has(requiredMigrations[1]);
  if (vapiTablePresent && !vapiMigrationApplied) {
    errors.push("vapi_tool_calls exists but 0002_vapi_integration.sql is not recorded in d1_migrations");
  }
  if (vapiMigrationApplied && !vapiTablePresent) {
    errors.push("0002_vapi_integration.sql is recorded but vapi_tool_calls is missing");
  }

  const guardAuditTablePresent = tables.has("guard_agent_query_audit");
  const guardAnalyticsMigrationApplied = migrations.has(requiredMigrations[2]);
  if (guardAuditTablePresent && !guardAnalyticsMigrationApplied) {
    errors.push(
      "guard_agent_query_audit exists but 0003_guard_query_analytics.sql is not recorded in d1_migrations",
    );
  }
  if (guardAnalyticsMigrationApplied && !guardAuditTablePresent) {
    errors.push(
      "0003_guard_query_analytics.sql is recorded but guard_agent_query_audit is missing",
    );
  }

  return errors;
}

export function validateSchema(tableNames, migrationNames, indexNames = requiredIndexes) {
  const tables = new Set(tableNames);
  const migrations = new Set([...migrationNames].map(normalizedMigrationName));
  const indexes = new Set(indexNames);
  const errors = validateBaseline(tables, migrations);

  const missingTables = requiredTables.filter((name) => !tables.has(name));
  if (missingTables.length > 0) {
    errors.push(`required tables are missing: ${missingTables.join(", ")}`);
  }

  const missingMigrations = requiredMigrations.filter((name) => !migrations.has(name));
  if (missingMigrations.length > 0) {
    errors.push(`required migrations are not recorded: ${missingMigrations.join(", ")}`);
  }

  const missingIndexes = requiredIndexes.filter((name) => !indexes.has(name));
  if (missingIndexes.length > 0) {
    errors.push(`required indexes are missing: ${missingIndexes.join(", ")}`);
  }

  return [...new Set(errors)];
}

function runQuery(sql, target) {
  const targetFlag = target === "local" ? "--local" : "--remote";
  const persistenceArgs = target === "local" && process.env.VOICEAGENT_D1_PERSIST_TO
    ? ["--persist-to", process.env.VOICEAGENT_D1_PERSIST_TO]
    : [];
  const result = spawnSync(
    process.execPath,
    [
      wranglerEntry,
      "d1",
      "execute",
      "voice-agent",
      targetFlag,
      "--config",
      "wrangler.jsonc",
      ...persistenceArgs,
      "--command",
      sql,
      "--json",
    ],
    {
      cwd: backendDirectory,
      encoding: "utf8",
      env: { ...process.env, CI: process.env.CI ?? "true" },
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    },
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const detail = result.stderr.trim() || `Wrangler exited with status ${result.status}`;
    throw new Error(detail);
  }

  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    throw new Error("Wrangler returned invalid JSON while checking the D1 schema");
  }
}

function readState(target) {
  const tableRows = extractRows(
    runQuery("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name", target),
  );
  const tables = setFromRows(tableRows);
  const migrations = tables.has("d1_migrations")
    ? setFromRows(extractRows(runQuery("SELECT name FROM d1_migrations ORDER BY name", target)))
    : new Set();
  const indexes = setFromRows(
    extractRows(runQuery("SELECT name FROM sqlite_schema WHERE type = 'index' ORDER BY name", target)),
  );

  return { indexes, migrations, tables };
}

function main() {
  const mode = process.argv[2];
  const targetArgument = process.argv[3];
  const target = targetArgument === "--local" ? "local" : "remote";
  if (mode !== "baseline" && mode !== "schema") {
    throw new Error("Usage: node scripts/verifyD1Schema.mjs <baseline|schema> [--local|--remote]");
  }
  if (targetArgument && targetArgument !== "--local" && targetArgument !== "--remote") {
    throw new Error(`Unsupported D1 target: ${targetArgument}`);
  }

  const { indexes, migrations, tables } = readState(target);
  const errors = mode === "baseline"
    ? validateBaseline(tables, migrations)
    : validateSchema(tables, migrations, indexes);

  if (errors.length > 0) {
    for (const error of errors) {
      process.stderr.write(`D1 ${mode} check failed: ${error}\n`);
    }
    process.exitCode = 1;
    return;
  }

  const presentRequiredTables = requiredTables.filter((name) => tables.has(name)).length;
  const normalizedMigrations = new Set([...migrations].map(normalizedMigrationName));
  const presentRequiredMigrations = requiredMigrations.filter((name) =>
    normalizedMigrations.has(name),
  ).length;
  const presentRequiredIndexes = requiredIndexes.filter((name) => indexes.has(name)).length;
  process.stdout.write(
    `D1 ${target} ${mode} check passed: ${presentRequiredTables}/${requiredTables.length} required tables, ` +
      `${presentRequiredMigrations}/${requiredMigrations.length} required migrations, ` +
      `${presentRequiredIndexes}/${requiredIndexes.length} required indexes.\n`,
  );
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`D1 verification failed: ${message}\n`);
    process.exitCode = 1;
  }
}
