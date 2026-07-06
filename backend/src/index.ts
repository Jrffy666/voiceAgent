import { config } from "./config";
import { buildServer } from "./server";

async function main(): Promise<void> {
  const app = buildServer();
  await app.listen({
    host: config.host,
    port: config.port,
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
