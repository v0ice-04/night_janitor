import { loadConfig } from './config.js';
import { runNightJanitor } from './orchestrator.js';

async function main(): Promise<void> {
  const config = loadConfig();
  await runNightJanitor(config);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[night-janitor] Fatal error: ${message}`);
  process.exitCode = 1;
});
