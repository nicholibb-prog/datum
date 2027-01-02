/**
 * Small helper for Ollama, the free local model program.
 *
 *   npm run okkin -- health | start | stop
 *   npm run okkin -- summarize "headline"
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

import "./load-env.mjs";
import { healthRequest, summarizeRequest } from "../src/lib/okkin.ts";

const pidFile = "data/okkin-ollama.pid";
const command = process.argv[2] ?? "health";

if (command === "health") {
  const req = healthRequest(process.env);
  const response = await fetch(req.url, { headers: req.headers, signal: AbortSignal.timeout(4_000) }).catch(() => null);
  console.log(response?.ok ? "Ollama is running." : `Ollama is not answering at ${new URL(req.url).origin}.`);
  process.exit(response?.ok ? 0 : 1);
}

if (command === "start") {
  healthRequest({ ...process.env, OLLAMA_HOST: "127.0.0.1:11434" });
  mkdirSync("data", { recursive: true, mode: 0o700 });
  const child = spawn("ollama", ["serve"], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, OLLAMA_HOST: "127.0.0.1:11434" },
  });
  child.unref();
  if (!child.pid) {
    process.stderr.write("Ollama did not start. Install Ollama and bind it to 127.0.0.1:11434.\n");
    process.exit(1);
  }
  writeFileSync(pidFile, `${child.pid}\n`, { mode: 0o600 });
  process.stdout.write(`started ${child.pid} on 127.0.0.1:11434\n`);
  process.exit(0);
}

if (command === "stop") {
  if (!existsSync(pidFile)) {
    process.stderr.write("No Okkin pid file. If you started ollama serve yourself, stop that process.\n");
    process.exit(1);
  }
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  let running = "";
  try {
    // What program holds that number now: a stopped Ollama's number can be reused.
    running =
      process.platform === "win32"
        ? execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/NH"], { encoding: "utf8" })
        : readFileSync(`/proc/${pid}/cmdline`, "utf8");
  } catch {
    rmSync(pidFile, { force: true });
    process.stderr.write("The recorded process is gone.\n");
    process.exit(1);
  }
  if (!running.toLowerCase().includes("ollama")) {
    process.stderr.write("Refusing to stop a process that is not ollama.\n");
    process.exit(1);
  }
  process.kill(pid, "SIGTERM");
  rmSync(pidFile, { force: true });
  process.stdout.write("stopped\n");
  process.exit(0);
}

if (command === "summarize") {
  const prompt = process.argv.slice(3).join(" ").trim();
  if (!prompt) {
    process.stderr.write('usage: npm run okkin -- summarize "headline"\n');
    process.exit(1);
  }
  const req = summarizeRequest(prompt, process.env);
  const response = await fetch(req.url, {
    method: "POST",
    headers: req.headers,
    body: req.body,
    signal: AbortSignal.timeout(120_000),
    redirect: "error",
  }).catch(() => null);
  if (!response?.ok) {
    console.error(response ? `Ollama answered with error ${response.status}. Is the model installed?` : `Ollama is not answering at ${new URL(req.url).origin}.`);
    process.exit(1);
  }
  const payload = await response.json();
  const text = typeof payload.response === "string" ? payload.response : "";
  process.stdout.write(`${text}\n`);
  process.exit(0);
}

process.stderr.write("usage: npm run okkin -- health|start|stop|summarize\n");
process.exit(1);
