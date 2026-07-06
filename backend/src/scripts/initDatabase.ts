import { config } from "../config";
import { AppDatabase } from "../db/database";

async function main(): Promise<void> {
  const database = new AppDatabase(config.databaseUrl, config.schemaPath, config.databaseTimezone);
  try {
    await database.initializeSchema();
    console.log(`Initialized PostgreSQL schema with timezone ${config.databaseTimezone}`);
  } finally {
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
