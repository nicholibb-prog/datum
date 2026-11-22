# Datum on a host without systemd or sudo (ProArt WSL)

1. Unpack the zip to `~/datum` (a user directory; no sudo needed).
   Zip unpacking drops the executable bit, so restore it:
   `chmod +x ops/datum-user.sh ops/datum-smoke.sh`
2. `cd ~/datum && npm ci && npm test && npm run build`
3. `ops/datum-user.sh start`, then `ops/datum-user.sh status` (expect `http 200`).
   Regression smoke for ISS-056 (port 43199, loopback only):
   `ops/datum-smoke.sh` prints `PASS-ISS-056` when start, stop (nothing on the
   port), start again, and `/api/events` 200 all hold.
4. Optional start at Windows logon (no admin needed):
   `schtasks /Create /SC ONLOGON /TN DatumUser /TR "wsl.exe -u oc -- bash -lc '~/datum/ops/datum-user.sh start'"`

The script always forces BIND_HOST=127.0.0.1 and clears DASH_TOKEN. A crash restarts after 2 s. Logs and the pid file live under `data/` (gitignored). `ops/datum.service` is unchanged for systemd hosts.

## geo-t2390: Node 22 and the supervisor

`ops/datum-env.sh` is sourced by `datum-user.sh` and the supervisor. It puts a
Node >= 22 first on PATH (the distro default here is 18, which cannot run the
start shim) and pins `PORT=43123 BIND_HOST=127.0.0.1`.

`ops/datum-supervise.sh` is now the entry point that Windows and Nick should use:

- `ensure` - start the supervisor only if it is not running (the Windows task
  calls this; running it twice prints "already running" and does nothing).
- `status` - supervisor pid, app process group, and the HTTP code.
- `stop` / `resume` - stop both and write/remove `data/datum-stopped`.
- `run` - the loop itself. A crash restarts after 3 s; an app that is alive but
  answering nothing for 3 probes is killed and restarted; more than 6 restarts
  in 300 s means a 180 s cool-down instead of a spin; a port held by a process
  the supervisor does not own is never fought. Every decision is appended to
  `data/datum-supervisor.log`.
