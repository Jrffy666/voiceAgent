import assert from "node:assert/strict";
import test from "node:test";

import {
  extractRows,
  initialTables,
  requiredMigrations,
  requiredTables,
  validateBaseline,
  validateSchema,
} from "../scripts/verifyD1Schema.mjs";

test("extractRows accepts Wrangler's array response", () => {
  assert.deepEqual(
    extractRows([{ results: [{ name: "visitor_sessions" }] }]),
    [{ name: "visitor_sessions" }],
  );
});

test("baseline guard allows a genuinely empty database", () => {
  assert.deepEqual(validateBaseline(new Set(), new Set()), []);
});

test("baseline guard rejects manually-created tables without a migration ledger", () => {
  const errors = validateBaseline(new Set(initialTables), new Set());
  assert.ok(errors.some((error) => error.includes("not recorded")));
});

test("baseline guard rejects a migration ledger whose tables are incomplete", () => {
  const errors = validateBaseline(
    new Set(initialTables.slice(0, -1)),
    new Set([requiredMigrations[0]]),
  );
  assert.ok(errors.some((error) => error.includes("partial initial schema")));
  assert.ok(errors.some((error) => error.includes("tables are missing")));
});

test("schema verification accepts the complete production baseline", () => {
  assert.deepEqual(
    validateSchema(new Set(requiredTables), new Set(requiredMigrations)),
    [],
  );
});

test("schema verification normalizes migration paths", () => {
  assert.deepEqual(
    validateSchema(
      new Set(requiredTables),
      new Set(["legacy/0001_initial.sql", "nested\\0002_vapi_integration.sql"]),
    ),
    [],
  );
});

test("schema verification reports missing migrations and tables", () => {
  const errors = validateSchema(new Set(), new Set());
  assert.ok(errors.some((error) => error.includes("required tables are missing")));
  assert.ok(errors.some((error) => error.includes("required migrations are not recorded")));
});
