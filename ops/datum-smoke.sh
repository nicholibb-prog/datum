#!/usr/bin/env bash
# ISS-056 regression smoke. Loopback only, never port 43123 unless the live
# service is already stopped. Usage: ops/datum-smoke.sh [port]   (default 43199)
# Proves: start -> /api/events 200 -> stop -> nothing listening -> start -> 200.
# Also checks the summarize origin gate (cross-site 403, same-origin not 403).
set -euo pipefail
PORT="${1:-43199}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
BASE="http://127.0.0.1:$PORT"
export PORT
fail() { echo "FAIL: $*" >&2; exit 1; }

listening() {
  # Prints matching sockets (count only is enough for the assertion).
  ss -ltnp 2>/dev/null | grep -c ":$PORT " || true
}

code() { curl -s -o /dev/null -w "%{http_code}" --max-time 10 "$1" || echo 000; }

wait_http() {
  for _ in $(seq 1 60); do
    if [ "$(code "$BASE/api/events")" = "200" ]; then return 0; fi
    sleep 1
  done
  return 1
}

echo "1) start on 127.0.0.1:$PORT"
"$DIR/ops/datum-user.sh" start
wait_http || fail "events did not return 200 after start"
echo "   /api/events: $(code "$BASE/api/events") ; listeners on $PORT: $(listening)"

echo "2) stop"
"$DIR/ops/datum-user.sh" stop
sleep 1
[ "$(listening)" = "0" ] || { ss -ltnp | grep ":$PORT "; fail "port $PORT still listened on after stop (ISS-056)"; }
echo "   listeners on $PORT after stop: $(listening)"

echo "3) start again (the old next-server child would have held the port)"
"$DIR/ops/datum-user.sh" start
wait_http || fail "events did not return 200 after restart"
echo "   /api/events: $(code "$BASE/api/events")"

echo "4) summarize origin gate"
cross=$(curl -s -o /dev/null -w "%{http_code}" --max-time 10 -X POST \
  -H "content-type: application/json" -H "sec-fetch-site: cross-site" \
  --data '{"title":"smoke"}' "$BASE/api/summarize" || echo 000)
same=$(curl -s -o /dev/null -w "%{http_code}" --max-time 20 -X POST \
  -H "content-type: application/json" -H "origin: http://127.0.0.1:$PORT" \
  --data '{"title":"smoke"}' "$BASE/api/summarize" || echo 000)
[ "$cross" = "403" ] || fail "cross-site summarize should be 403, got $cross"
[ "$same" != "403" ] || fail "same-origin summarize was refused ($same)"
echo "   cross-site: $cross ; same-origin: $same (503 = Ollama down, which is allowed)"

echo "5) stop and leave nothing behind"
"$DIR/ops/datum-user.sh" stop
sleep 1
[ "$(listening)" = "0" ] || fail "port $PORT still listened on at the end"
echo "   listeners on $PORT: $(listening)"
echo "PASS-ISS-056"
