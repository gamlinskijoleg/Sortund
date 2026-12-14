# Server and ops scripts

Server `olegserver` (SSH alias, login shell zsh). Layout, logs, backups and restore: `README.md`,
Deployment.

- `sortund_alerts.py` and `sortund_backup.py` run from cron on the server and are copied by hand after a
  change: `scp ops/sortund_backup.py ops/sortund_alerts.py olegserver:sortund/` (backup imports alerts).
- Alerts match backend stderr errors and worker `[ERROR]` / `Traceback` lines: keep those log formats.
- Runtime secrets: `~/sortund/{backend,postgres,worker,alert}.env`. Work with variable names only; values
  never appear in output.
- Funnel serves `127.0.0.1:3000` only. Port 3001 (admin) stays tailnet-only through
  `tailscale serve --https=8443`.
- Tests: `cd apps/ai-worker && uv run pytest ../../ops`.
