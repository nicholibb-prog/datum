#!/usr/bin/env bash
# Datum without systemd or sudo, for WSL and other no-systemd hosts.
# Install under a user directory, e.g. ~/datum. Always binds 127.0.0.1.
# Usage: ops/datum-user.sh start|stop|status|run
#
# ISS-056: the run loop is the session leader (setsid), so `stop` can kill the
# whole process group: the loop, `npm start`, and the next-server child. The old
# stop only signalled the loop's direct children, so next-server stayed bound to
# the port and the next `start` could not bind (EADDRINUSE).
#
# geo-t2390: `start` no longer trusts the pidfile alone. A stale pidfile (a
# group id the kernel later reused, or a pidfile written before the loop died)
# used to leave port 43123 with two owners fighting. Now start refuses when the
# port is already served, and clears a pidfile whose group is gone.
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
APPDIR="$DIR"
# Pin Node >= 22 and the loopback bind for every path (start, supervisor, the
# Windows logon task). Without this the default /usr/bin/node 18 cannot run
# server.js ("bad option: --experimental-strip-types").
# shellcheck source=ops/datum-env.sh
. "$DIR/ops/datum-env.sh"
PORT="${PORT:-43123}"
PIDFILE="$DIR/data/datum-user.pid"
LOG="$DIR/data/datum-user.log"
mkdir -p "$DIR/data"
# geo-fix2: status/start may be called from Windows (no TTY): always pin port.
export PORT="${PORT:-43123}" BIND_HOST=127.0.0.1

group_alive() {
  # True while any member of the recorded process group still exists.
  pg="$(cat "$PIDFILE" 2>/dev/null || true)"
  [ -n "$pg" ] && kill -0 -- "-$pg" 2>/dev/null
}

port_served() {
  curl -s -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/" 2>/dev/null
}

run_loop() {
  # Same as Restart=always, RestartSec=2. Loopback only: datum-env.sh pins it.
  export NODE_ENV=production BIND_HOST=127.0.0.1 PORT
  unset DASH_TOKEN
  cd "$DIR"
  # geo-fix2: hold the app lock for the whole run loop (kernel frees it if we die).
  exec 8>"$DIR/data/datum-user.lock"
  if ! flock -n 8; then
    echo "datum-user: another run loop holds the app lock; exiting $$" >&2
    exit 0
  fi
  while true; do
    npm start >>"$LOG" 2>&1 || true
    sleep 2
  done
}

case "${1:-status}" in
  run) run_loop ;;
  start)
    if group_alive; then echo "running pid $(cat "$PIDFILE")"; exit 0; fi
    # A pidfile whose group is gone is stale: drop it before anything else.
    rm -f "$PIDFILE"
    if port_served; then
      echo "already serving 127.0.0.1:$PORT (not started again)"
      exit 0
    fi
    # geo-fix2: single app instance. flock (fd 8, non-blocking) is held by the
    # run loop for its whole life. If another loop already holds it, start is a
    # no-op instead of a second npm fighting for the port.
    (
      exec 8>"$APPDIR/data/datum-user.lock"
      if ! flock -n 8; then
        echo "already running (app lock held)"
        exit 0
      fi
      # setsid makes the loop a session/process-group leader so stop can group-kill.
      if command -v setsid >/dev/null 2>&1; then
        setsid nohup "$0" run >/dev/null 2>&1 &
      else
        nohup "$0" run >/dev/null 2>&1 &
      fi
      pgid=$!
      echo "$pgid" >"$PIDFILE"
      echo "started pid $pgid on 127.0.0.1:$PORT"
    ) ;;
  stop)
    if ! group_alive; then rm -f "$PIDFILE"; echo "not running"; exit 0; fi
    pg="$(cat "$PIDFILE")"
    kill -TERM -- "-$pg" 2>/dev/null || true
    for _ in $(seq 1 20); do
      group_alive || break
      sleep 0.25
    done
    if group_alive; then
      kill -KILL -- "-$pg" 2>/dev/null || true
      sleep 0.5
    fi
    rm -f "$PIDFILE"
    if group_alive; then echo "stop failed: process group $pg survived"; exit 1; fi
    echo "stopped" ;;
  status)
    if group_alive; then echo "running pid $(cat "$PIDFILE")"; else echo "not running"; fi
    if [ -f "$DIR/data/datum-supervisor.pid" ]; then
      sup="$(cat "$DIR/data/datum-supervisor.pid" 2>/dev/null || true)"
      if [ -n "$sup" ] && kill -0 -- "-$sup" 2>/dev/null; then echo "supervisor pid $sup"; else echo "supervisor not running"; fi
    else
      echo "supervisor not installed"
    fi
    curl -s -o /dev/null --max-time 4 -w "http %{http_code}\n" "http://127.0.0.1:$PORT/" || echo "http down" ;;
  *) echo "usage: $0 start|stop|status|run"; exit 2 ;;
esac
