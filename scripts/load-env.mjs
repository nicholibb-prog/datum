/**
 * Reads the desk's settings file, .env.local, into this process. Next does the
 * same for the app itself; the launcher and the helper scripts need PORT,
 * BIND_HOST and DASH_TOKEN before or without it. A value already set in the
 * terminal wins over the file.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

for (const name of [".env.local", ".env"]) {
  const file = join(process.cwd(), name);
  if (existsSync(file)) process.loadEnvFile(file);
}
