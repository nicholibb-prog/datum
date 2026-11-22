#!/usr/bin/env bash
# Supervisor for the Datum desk.
#
#   ops/datum-supervise.sh run        foreground supervisor loop (the scheduled
#                                     task and `ensure` use this)
#   ops/datum-supervise.sh ensure      start the supervisor if it is not already
#                                     running; print nothing else. Exit 0 either way.
#                                     THIS is what the Windows task calls: running
#                                     twice is a no-op.
#   ops/datum-supervise.sh status      supervisor pid, app pid, and an HTTP probe
#   ops/datum-supervise.sh stop        stop loop and app (group TERM, then KILL)
#
# Policy
#  - one supervisor, one app, one process group for each (setsid).
#  - the app is probed with curl on 127.0.0.1:$PORT every PROBE_SECS.
#  - a crash (process group gone) restarts after BACKOFF first seconds.
#  - a hang (process alive, HTTP dead HANG_LIMIT times) is killed and restarted.
#  - no restart when the port is held by a process we do not own (EADDRINUSE
#    storms in data/datum-user.log came from exactly that).
#  - restart BUDGET within SPAN seconds; over budget the loop backs off for
#    COOL seconds and records the stall. It never spins.
#  - `stop` writes data/datum-stopped so `ensure` and the logon task respect a
#    deliberate stop; the 15-minute health task clears the marker.
# geo-fix2 (t2390u): set -e removed. Under `errexit` any computed test that
# ends up false (the last `[ ... ]` in a loop body, `group_alive` on a dead
# group, the final `[ -n "$pg" ]` in start_app) exited the whole supervisor
# silently right after "start requested" -- that is why two `run` processes sat
# alive with the app down. Functions below now return explicit codes.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=ops/datum-env.sh
. "$HERE/datum-env.sh"

PORT="${DATUM_PORT}"
LOG="${DATUM_LOG}"
SUP_LOG="${DATUM_SUP_LOG}"
SUP_PID="${DATUM_SUP_PIDFILE}"
STOP_MARK="$DATUM_DIR/data/datum-stopped"
PROBE_SECS="${DATUM_PROBE_SECS:-10}"
HANG_LIMIT="${DATUM_HANG_LIMIT:-3}"
BACKOFF="${DATUM_BACKOFF:-3}"
BUDGET="${DATUM_BUDGET:-6}"
SPAN="${DATUM_SPAN:-300}"
COOL="${DATUM_COOL:-180}"
# Item 190: silence is the failure mode that hid a 27 h dead lane and four dead
# feeds. Probe the two cheap JSON routes every ALERT_EVERY healthy probes
# (6 x 10 s = about a minute) and append any transition line to the supervisor
# log, which the operator already reads.
ALERT_EVERY="${DATUM_ALERT_EVERY:-6}"
ALERT_SCRIPT="$DATUM_DIR/scripts/datum-alert.mjs"
ALERT_STATE="$DATUM_DIR/data/datum-alert-state.json"
alert_tick=0

now_ms() { date +%s%3N; }
stamp() { date -u +"%Y-%m-%dT%H:%M:%SZ"; }
say() { printf '%s %s\n' "$(stamp)" "$*" >>"$SUP_LOG"; }

# Item 164: cap both logs (10 MiB x 3 for the app, 1 MiB x 2 for the
# supervisor). The app holds the file open with O_APPEND, so a truncate keeps
# working: the next write lands at the new end. Copy first, then truncate.
rotate_log() {
  local f="$1" max="$2" keep="$3" size i
  [ -f "$f" ] || return 0
  size="$(stat -c%s "$f" 2>/dev/null || echo 0)"
  [ "$size" -gt "$max" ] || return 0
  i="$keep"
  while [ "$i" -gt 1 ]; do
    [ -f "$f.$((i - 1))" ] && mv -f "$f.$((i - 1))" "$f.$i"
    i=$((i - 1))
  done
  cp -f "$f" "$f.1" 2>/dev/null || true
  : >"$f"
  say "rotated $(basename "$f") at ${size} bytes"
}

# Item 181: probe the cheap health route, not `/` (which renders the page).
# The old probe allowed 2 s; a build stall pushed the page past it and the
# watchdog killed healthy processes. The health route never builds, so a 5 s
# budget only fires on real event-loop starvation (max observed stall 4.2 s).
http_code() {
  curl -s -o /dev/null --connect-timeout 1 --max-time 5 -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" 2>/dev/null || true
}

group_alive() {
  local pg="$1"
  { [ -n "$pg" ] && kill -0 -- "-$pg" 2>/dev/null; } || return 1
  return 0
}

# Item 190: one line per transition, never per probe. The script is deliberately
# incapable of failing the supervisor: timeout, missing node and a dead HTTP
# route all fall through to `true`. Output is appended to the supervisor log so
# `ops/datum-supervise.sh log` shows ALERT/OK next to restart lines.
run_alert() {
  [ -f "$ALERT_SCRIPT" ] || return 0
  local node="${DATUM_NODE_BIN:-}"
  [ -n "$node" ] && [ -x "$node" ] || node="$(command -v node 2>/dev/null || true)"
  [ -n "$node" ] || return 0
  local line
  line="$(timeout 20 "$node" "$ALERT_SCRIPT" "http://127.0.0.1:$PORT" "$ALERT_STATE" 2>/dev/null || true)"
  [ -n "$line" ] || return 0
  printf '%s\n' "$line" >>"$SUP_LOG"
}

# Single-instance helpers (geo-fix2). One lock file for `run`, one for the app
# loop in datum-user.sh; flock is released by the kernel when the holder dies,
# so a stale pidfile can never block a fresh start and `ensure` can never make
# a duplicate.
LOCK="${DATUM_DIR}/data/datum-supervisor.lock"
APPLOCK="${DATUM_DIR}/data/datum-user.lock"

sup_lock_free() {
  [ -f "$LOCK" ] || return 1
  ! flock -n "$LOCK" true 2>/dev/null
}

# geo-fix2 (t2402): every live `run` supervisor, newest pid first. Pure /proc
# scan so it needs no pgrep and never mistakes the app loop for a supervisor.
refresh_sups() {
  sups=()
  local p pid a
  for p in /proc/[0-9]*; do
    pid="${p#/proc/}"
    [ "$pid" = "$$" ] && continue
    [ -r "$p/cmdline" ] || continue
    a="$(tr '\0' '\n' <"$p/cmdline" 2>/dev/null)" || continue
    printf '%s\n' "$a" | sed -n '2p;3p' | tr '\n' ' ' | grep -q 'datum-supervise\.sh run' || continue
    sups+=("$pid")
  done
  if [ "${#sups[@]}" -gt 1 ]; then
    mapfile -t sups < <(printf '%s\n' "${sups[@]}" | sort -n)
  fi
}

# True while a datum-user.sh run loop is alive (any generation).
app_loop_running() {
  local p a
  for p in $(pgrep -f 'ops/datum-user\.sh run' 2>/dev/null); do
    [ "$p" = "$$" ] && continue
    a="$(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null || true)"
    case "$a" in *datum-user.sh\ run*) return 0 ;; esac
  done
  return 1
}

pid_is_supervisor() {
  local pid="$1"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null || return 1
  tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -q 'datum-supervise\.sh run'
}

port_owner_pid() {
  # PID listening on 127.0.0.1:$PORT, or empty.
  ss -ltnpH "sport = :$PORT" 2>/dev/null | sed -n 's/.*pid=\([0-9]*\).*/\1/p' | head -1
}

wait_http() {
  # Up to $1 seconds for a non-5xx answer; returns 0 on success.
  local budget="${1:-45}" waited=0 code
  while [ "$waited" -lt "$budget" ]; do
    code="$(http_code)"
    case "$code" in 2*|3*) return 0 ;; esac
    sleep 1
    waited=$((waited + 1))
  done
  return 1
}

start_app() {
  local pg owner
  pg="$(cat "$DATUM_PIDFILE" 2>/dev/null || true)"
  if group_alive "$pg"; then
    say "app already running in group $pg"
    return 0
  fi
  # geo-fix2: a pidfile whose group is gone is stale. datum-user.sh start used
  # to leave it in place, so a port held by that same (invisible) old server
  # read as "not ours" and the supervisor refused every restart.
  if [ -n "$pg" ]; then
    say "clearing stale app pidfile (group $pg gone)"
    rm -f "$DATUM_PIDFILE"
  fi
  owner="$(port_owner_pid)"
  if [ -n "$owner" ]; then
    # geo-fix2: an owner we cannot see (empty pid) still blocks a bind; say so.
    say "port $PORT held by pid '${owner:-unknown}' that is not ours; not starting another"
    return 1
  fi
  rm -f "$DATUM_PIDFILE"
  cd "$DATUM_DIR"
  # datum-user.sh start setsids its own run loop and writes the pidfile; the
  # run loop is what restarts npm on exit. The supervisor only decides WHEN.
  # geo-fix2 (t2402): 9>&- MUST stay here. The child inherits open fds, so
  # without it the app loop kept the supervisor's flock (fd 9) alive after the
  # supervisor died; ensure then saw "lock held" with no supervisor and
  # refused to start one, and a second `run` could be told it was a duplicate
  # of a lock nobody was supervising.
  if setsid nohup "$DATUM_DIR/ops/datum-user.sh" start 9>&- >>"$LOG" 2>&1; then
    :
  fi
  sleep 1
  pg="$(cat "$DATUM_PIDFILE" 2>/dev/null || true)"
  say "start requested; group=${pg:-unknown}"
  if [ -n "$pg" ]; then return 0; fi
  return 1
}

stop_app() {
  local pg
  pg="$(cat "$DATUM_PIDFILE" 2>/dev/null || true)"
  # geo6: a missing pidfile is not "no app". The app group had run without one
  # since 16:28 and `restart` left it holding :43123 ("a run loop is booting").
  # Start from the pidfile, then add any live next-server group on our port.
  local pids=() pid
  [ -n "$pg" ] && pids+=("$pg")
  # geo6: the listener's own group, not its pid -- the /proc scan below caught
  # pid 108581 (the command substitution's own bash) and died on errexit.
  local owner
  owner="$(port_owner_pid)"
  if [ -n "$owner" ]; then pids+=("$(ps -o pgid= -p "$owner" 2>/dev/null | tr -d ' ')"); fi
  for pg in "${pids[@]}"; do
    if group_alive "$pg"; then
      kill -TERM -- "-$pg" 2>/dev/null || true
      local i
      for i in $(seq 1 40); do
        group_alive "$pg" || break
        sleep 0.25
      done
      group_alive "$pg" && kill -KILL -- "-$pg" 2>/dev/null || true
      say "app group $pg stopped"
    fi
  done
  rm -f "$DATUM_PIDFILE"
}

run_loop() {
  mkdir -p "$DATUM_DIR/data"
  # geo-fix2: one supervisor per machine. fd 9 stays open for the whole loop;
  # a second `run` (scheduled task, manual, logon) exits immediately.
  exec 9>"$LOCK"
  if ! flock -n 9; then
    say "another supervisor already holds $LOCK; exiting duplicate $$"
    exit 0
  fi
  echo "$$" >"$SUP_PID"
  say "supervisor $$ up; locked ${LOCK}; port $PORT; probe ${PROBE_SECS}s; budget ${BUDGET}/${SPAN}s"
  local stamps=() fails=0
  if [ -f "$STOP_MARK" ]; then
    say "stop marker present; staying idle until it is removed"
  fi
  while true; do
    rotate_log "$LOG" 10485760 3
    rotate_log "$SUP_LOG" 1048576 2
    if [ -f "$STOP_MARK" ]; then
      sleep "$PROBE_SECS"
      continue
    fi
    local code pg
    code="$(http_code)"
    pg="$(cat "$DATUM_PIDFILE" 2>/dev/null || true)"
    case "$code" in
      2*|3*)
        fails=0
        alert_tick=$((alert_tick + 1))
        if [ "$ALERT_EVERY" -gt 0 ] && [ "$alert_tick" -ge "$ALERT_EVERY" ]; then
          alert_tick=0
          run_alert
        fi
        sleep "$PROBE_SECS"
        continue
        ;;
    esac
    if ! group_alive "$pg"; then
      # A fresh app (Next cold start) can take tens of seconds before it binds.
      # Give it a grace window before calling it a crash, or `stop; resume`
      # would kill its own healthy second start.
      # A cold Next start can take tens of seconds before it binds, but only
      # while something is actually listening. If nothing owns the port the
      # group is truly gone -- do not burn the grace window on a dead app
      # (geo-fix2: that turned a 60s recovery into ~4 minutes).
      if [ -n "$pg" ] && [ -n "$(port_owner_pid)" ] && wait_http "${DATUM_BOOT_SECS:-45}"; then
        say "app group $pg came up within ${DATUM_BOOT_SECS:-45}s"
        fails=0
        continue
      fi
      # geo-fix2: the app loop rewrites its pidfile on every npm respawn, so a
      # pidfile read can be one generation stale. Never stack a second npm on
      # top of a booting one; look for the run loop itself first.
      if app_loop_running; then
        say "app group '${pg:-none}' gone but a run loop is booting; waiting"
        if wait_http "${DATUM_BOOT_SECS:-45}"; then fails=0; continue; fi
        say "run loop present but no http after ${DATUM_BOOT_SECS:-45}s; restarting"
      fi
      say "app group '${pg:-none}' is gone (http '${code:-000}'); restarting"
      fails=0
    else
      fails=$((fails + 1))
      say "app group $pg alive but http '${code:-000}' (miss $fails/$HANG_LIMIT)"
      if [ "$fails" -lt "$HANG_LIMIT" ]; then
        sleep "$PROBE_SECS"
        continue
      fi
      say "hung; killing group $pg"
      stop_app
      fails=0
    fi
    # Restart budget: drop stamps older than SPAN.
    local cutoff t
    local kept=()
    cutoff=$(( $(now_ms) - SPAN * 1000 ))
    if [ "${#stamps[@]}" -gt 0 ]; then
      for t in "${stamps[@]}"; do
        if [ -n "$t" ] && [ "$t" -ge "$cutoff" ]; then kept+=("$t"); fi
      done
    fi
    stamps=()
    if [ "${#kept[@]}" -gt 0 ]; then stamps=("${kept[@]}"); fi
    if [ "${#stamps[@]}" -ge "$BUDGET" ]; then
      say "restart budget ${BUDGET}/${SPAN}s exhausted; cooling ${COOL}s instead of spinning"
      sleep "$COOL"
      stamps=()
    fi
    stamps+=("$(now_ms)")
    start_app || true
  done
}

ensure() {
  mkdir -p "$DATUM_DIR/data"
  local pg code sups
  refresh_sups
  pg="${sups[0]:-}"
  # geo-fix2: a live `run` process is the only proof of a supervisor. A lock
  # held by anything else (an orphaned app loop, a shell that merged stderr
  # onto fd 9) is not supervision -- start_app now closes fd 9 (9>&-) so the
  # app loop can no longer keep the supervisor lock alive.
  if [ -n "$pg" ]; then
    # Already supervised: make sure the app answers without starting a second
    # copy. A dead app is left to the loop, which owns the restart budget.
    code="$(http_code)"
    say "ensure: supervisor $pg already up; app http '${code:-000}'"
    printf 'already running: supervisor %s, app http %s\n' "$pg" "${code:-000}"
    return 0
  fi
  if [ -f "$STOP_MARK" ]; then
    # t2560: a stop marker is an operator decision, not debris. The 15-minute
    # task used to CLEAR it here ("stale marker") and restart the desk, which
    # undid every deliberate `stop`. Only `resume`/`restart` or deleting the
    # marker resumes service; `ensure` starts nothing while it exists.
    say "ensure: stop marker present; leaving the desk stopped and starting nothing"
    printf 'stopped on purpose: %s present; not starting (use resume to resume)\n' "$STOP_MARK"
    return 0
  fi
  rm -f "$SUP_PID"
  setsid nohup "$0" run >>"$SUP_LOG" 2>&1 </dev/null &
  local tries=0
  while [ "$tries" -lt 20 ]; do
    pg="$(cat "$SUP_PID" 2>/dev/null || true)"
    if group_alive "$pg" && pid_is_supervisor "$pg"; then
      printf 'started supervisor %s\n' "$pg"
      return 0
    fi
    sleep 0.25
    tries=$((tries + 1))
  done
  if sup_lock_free; then
    printf 'ensure: supervisor did not come up; see %s\n' "$SUP_LOG"
    return 1
  fi
  printf 'ensure: supervisor already held the lock; not starting a duplicate\n'
  return 0
}

status() {
  local pg spg code sups
  pg="$(cat "$DATUM_PIDFILE" 2>/dev/null || true)"
  spg="$(cat "$SUP_PID" 2>/dev/null || true)"
  code="$(http_code)"
  refresh_sups
  if [ "${#sups[@]}" -gt 0 ]; then printf 'supervisor running pid %s (lock held)\n' "${sups[0]}"; else printf 'supervisor not running\n'; fi
  if group_alive "$pg"; then printf 'app running group %s\n' "$pg"; else printf 'app not running\n'; fi
  if [ -f "$STOP_MARK" ]; then printf 'stop marker present\n'; fi
  case "${code:-000}" in
    2*|3*) printf 'http %s\n' "$code" ;;
    000) if group_alive "$pg"; then printf 'http 000 (booting or hung)\n'; else printf 'http down\n'; fi ;;
    *) printf 'http %s (unhealthy)\n' "$code" ;;
  esac
  [ "${code#2}" != "$code" ] || [ "${code#3}" != "$code" ]
}

stop_all() {
  touch "$STOP_MARK"
  stop_app
  local spg
  spg="$(cat "$SUP_PID" 2>/dev/null || true)"
  if group_alive "$spg"; then
    kill -TERM -- "-$spg" 2>/dev/null || true
    sleep 0.5
    if group_alive "$spg"; then kill -KILL -- "-$spg" 2>/dev/null || true; fi
  fi
  # geo-fix2 (t2402): also stop any duplicate that survived without the
  # pidfile. Pure-/proc scan so it works even where pgrep is absent.
  local p pid
  for p in /proc/[0-9]*; do
    pid="${p#/proc/}"
    [ "$pid" = "$$" ] && continue
    tr '\0' ' ' <"$p/cmdline" 2>/dev/null | grep -q 'datum-supervise\.sh run' || continue
    kill -TERM "$pid" 2>/dev/null || true
  done
  rm -f "$SUP_PID"
  say "supervisor stopped by operator; marker $STOP_MARK written"
  echo "stopped (marker written; delete data/datum-stopped to resume)"
}

case "${1:-status}" in
  run) run_loop ;;
  ensure) ensure ;;
  status) status ;;
  stop) stop_all ;;
  resume) rm -f "$STOP_MARK"; ensure ;;
  restart)
    # geo6 (BRIEF.ds4): `ops/datum-supervise.sh restart` stop+resume. Before
    # this verb a restart was usage exit 2 and the old app kept serving.
    stop_all >/dev/null
    rm -f "$STOP_MARK"
    ensure
    ;;
  *) echo "usage: $0 run|ensure|status|stop|resume|restart"; exit 2 ;;
esac
