# Server and ops scripts

What the scripts do: `README.md`, Deployment. The owner's server (access, logs, restore) is described in
`ops/SERVER.md`, which is git-ignored: keep hosts, addresses and paths of the server out of tracked docs.

- `sortund_alerts.py` and `sortund_backup.py` run from cron and are copied to the server by hand after a
  change, both together (backup imports alerts).
- Alerts match backend stderr errors and worker `[ERROR]` / `Traceback` lines: keep those log formats.
- Runtime secrets live in env files on the server. Work with variable names only; values never appear in
  output.
- Only port 3000 (app API) may be public. Port 3001 (admin) stays on the private network.
- Tests: `cd apps/ai-worker && uv run pytest ../../ops`.
