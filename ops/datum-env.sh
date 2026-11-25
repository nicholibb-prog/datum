#!/usr/bin/env bash
# Shared environment for every entry point (start / watchdog / scheduled task).
#
# Two things broke the desk after the WSL restart on 2026-11-14:
#   1. the default `node` in this distro is v18, and Next 16 + the start shim in
#      scripts/next-bind.mjs need `--experimental-strip-types` (Node >= 22.6).
#      Node 22 is installed under ~/.local but was never on PATH for a
#      non-interactive shell.
#   2. nothing inside WSL or on Windows started the app after boot.
# This file exports a PATH with the newest local Node first, and pins the
# loopback bind so no caller can widen it by accident.
set -euo pipefail

datum_pick_node() {
  local candidate version
  for candidate in \
    "${DATUM_NODE:-}" \
    "$HOME/.local/node-v22.12.0-linux-x64/bin" \
    "$HOME/.local/node-v24-linux-x64/bin" \
    "$HOME/.local/node-v23-linux-x64/bin" \
    "$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | sort -V | tail -1)/bin" \
    /usr/local/bin /usr/bin; do
    [ -n "$candidate" ] && [ -x "$candidate/node" ] || continue
    version="$("$candidate/node" -e 'process.stdout.write(String(process.versions.node.split(".")[0]))' 2>/dev/null || true)"
    if [ "${version:-0}" -ge 22 ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN_DIR="$(datum_pick_node || true)"
if [ -z "$NODE_BIN_DIR" ]; then
  echo "datum-env: no Node >= 22 found (need --experimental-strip-types). Install one under ~/.local." >&2
  exit 78
fi
export PATH="$NODE_BIN_DIR:/usr/local/bin:/usr/bin:/bin"
export DATUM_NODE_BIN="$NODE_BIN_DIR/node"

# Loopback only. PORT is fixed; BIND_HOST is not negotiable.
export PORT=43123
export BIND_HOST=127.0.0.1
export NODE_ENV=production
export NEXT_TELEMETRY_DISABLED=1
# t2429: 8 lanes measured ~6.5 DeepSeek answers/s; 16 drains a ~4.9k backlog in
# about half the time. deepseek.ts clamps this to DEEPSEEK_CONCURRENCY_MAX (16).
export CREW_CONCURRENCY=16
unset DASH_TOKEN || true

DATUM_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export DATUM_DIR
export DATUM_PORT="$PORT"
export DATUM_LOG="$DATUM_DIR/data/datum-user.log"
export DATUM_SUP_LOG="$DATUM_DIR/data/datum-supervisor.log"
export DATUM_PIDFILE="$DATUM_DIR/data/datum-user.pid"
export DATUM_SUP_PIDFILE="$DATUM_DIR/data/datum-supervisor.pid"

# t2413 pause: Okkin triage off while data/OKKIN_PAUSE exists (loopback dead port; dashboard stays up)
if [ -f "$DATUM_DIR/data/OKKIN_PAUSE" ]; then export OLLAMA_HOST=127.0.0.1:9; fi

# t2548 cheap triage lane (all overridable; defaults in src/lib/triage-lane-config.ts).
# geo-t2560: one pass every 4 min (worst wait 4:00 - 1:00 slack + 2:00 poll =
# 5:00), so the p95 run stays under 5 min; hard-clamped at 4 min in the lane.
export TRIAGE_PASS_INTERVAL_MS=${TRIAGE_PASS_INTERVAL_MS:-240000}
# Free local sort of every new row: short batches, a 20 s cool-down, 4b model,
# num_ctx 2048, keep_alive 60s. The lane is skipped above 70% host RAM.
# 24 rows per call: a 9B model answers 24 numbered rows completely in ~8 s,
# so a 1.6k-row backlog drains inside one 15-min pass (batch 6 + 20 s cooldown
# needed 90 min and never finished).
export OKKIN_BATCH_SIZE=${OKKIN_BATCH_SIZE:-24}
export OKKIN_COOLDOWN_MS=${OKKIN_COOLDOWN_MS:-2000}
export OKKIN_NUM_CTX=${OKKIN_NUM_CTX:-2048}
# 512 tokens: 24 rows x (label + 5-word summary) plus JSON syntax.
export OKKIN_NUM_PREDICT=${OKKIN_NUM_PREDICT:-512}
export OKKIN_KEEP_ALIVE=${OKKIN_KEEP_ALIVE:-60s}
export OKKIN_RAM_LIMIT_PCT=${OKKIN_RAM_LIMIT_PCT:-70}
# Hard daily DeepSeek cap in USD, Mountain Time day, persisted to data/.
export DEEPSEEK_DAILY_BUDGET_USD=${DEEPSEEK_DAILY_BUDGET_USD:-0.10}
export DEEPSEEK_BATCH_SIZE=${DEEPSEEK_BATCH_SIZE:-25}
export DEEPSEEK_LANE_CONCURRENCY=${DEEPSEEK_LANE_CONCURRENCY:-1}
# Ledger bound: 30 days, 20,000 entries; a kept row is never asked again.
export TRIAGE_LEDGER_MAX_DAYS=${TRIAGE_LEDGER_MAX_DAYS:-30}
export TRIAGE_LEDGER_MAX_ENTRIES=${TRIAGE_LEDGER_MAX_ENTRIES:-20000}
# t2548 switch: "on" runs the cheap pass instead of the per-change split pass.
# It stays "off" while data/OKKIN_PAUSE exists (the local model is paused).
if [ ! -f "$DATUM_DIR/data/OKKIN_PAUSE" ]; then export ENSEMBLE_TRIAGE=on; fi
