import { existsSync } from "node:fs";
import path from "node:path";

/** Scripts run outside Next.js, so load .env.local / .env ourselves. */
for (const file of [".env.local", ".env"]) {
  const full = path.resolve(process.cwd(), file);
  if (existsSync(full)) process.loadEnvFile(full);
}
