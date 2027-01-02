import { spawn } from "node:child_process";
import { createRequire } from "node:module";

import "./load-env.mjs";
import { resolveBindHost } from "../src/lib/bind-host.ts";
import { heapFlag } from "../src/lib/boot.ts";
import { loadSessionSecret } from "../src/lib/session-cookie.ts";

/**
 * Starts Next for `npm run dev`, `build` and `start`. Settings go through the
 * child's environment here, not through the npm script, because `NAME=value
 * command` is not understood by the Windows terminals.
 */
const require = createRequire(import.meta.url);
const mode = process.argv[2];
if (mode !== "dev" && mode !== "start" && mode !== "build") {
  process.stderr.write("usage: node scripts/next-bind.mjs dev|build|start\n");
  process.exit(1);
}

const host = resolveBindHost(process.env);
const port = (process.env.PORT ?? "").trim() || "43123";
const nextBin = require.resolve("next/dist/bin/next");
/** t2469: NODE_OPTIONS plus a pinned heap unless the caller already chose one. */
function withHeapFlag(current) {
  const base = (current ?? "").trim();
  const flag = heapFlag(process.env);
  return flag ? `${base} ${flag}`.trim() : base;
}
const building = mode === "build";
const child = spawn(process.execPath, building ? [nextBin, "build"] : [nextBin, mode, "--hostname", host, "--port", port], {
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    // A build needs neither the session key nor the pinned heap.
    ...(building
      ? {}
      : {
          SESSION_SECRET: loadSessionSecret(),
          // t2469: the app OOMed at Node's default heap right after boot; pin a
          // heap the live desk fits and never move memory we are still settling.
          NODE_OPTIONS: withHeapFlag(process.env.NODE_OPTIONS),
        }),
  },
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
