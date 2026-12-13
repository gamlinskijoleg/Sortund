#!/usr/bin/env python3
"""Daily backup of the Sortund Postgres database on the server.

Run by cron once a day (see README, "Database backups"). Each run:
- dumps the database from the `sortund-postgres` container with `pg_dump -Fc` (compressed custom
  format, restored with `pg_restore`) into ~/sortund/backups/sortund-<UTC time>.dump;
- checks the dump by listing it with `pg_restore --list` (it must contain table data);
- keeps the newest KEEP_DAILY dumps plus the newest dump of each of the last KEEP_MONTHLY months;
- on any failure sends a Telegram message (same bot and ~/sortund/alert.env as sortund_alerts.py).

User, database and password come from the container's own environment, so this script never reads
~/sortund/postgres.env. Standard library only; needs python3 and docker.
"""

from __future__ import annotations

import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from sortund_alerts import ENV_FILE, read_env, send, tool

BASE = Path.home() / "sortund"
BACKUP_DIR = BASE / "backups"
CONTAINER = "sortund-postgres"
PREFIX = "sortund-"
SUFFIX = ".dump"
KEEP_DAILY = 14
KEEP_MONTHLY = 6
TIMEOUT_S = 600

DUMP_CMD = 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc'


class BackupError(RuntimeError):
    pass


def dump(target: Path) -> Path:
    partial = target.with_suffix(".partial")
    try:
        with partial.open("wb") as out:
            partial.chmod(0o600)
            result = subprocess.run(  # noqa: S603 - fixed argument list, no user input
                [tool("docker"), "exec", CONTAINER, "sh", "-c", DUMP_CMD],
                stdout=out,
                stderr=subprocess.PIPE,
                timeout=TIMEOUT_S,
                check=False,
            )
    except BaseException:
        partial.unlink(missing_ok=True)
        raise
    if result.returncode != 0 or partial.stat().st_size == 0:
        partial.unlink(missing_ok=True)
        message = f"pg_dump failed (exit {result.returncode}): {result.stderr.decode(errors='replace').strip()}"
        raise BackupError(message)
    return partial


def verify(path: Path) -> int:
    """Returns the number of tables with data in the dump."""
    with path.open("rb") as source:
        result = subprocess.run(  # noqa: S603 - fixed argument list, no user input
            [tool("docker"), "exec", "-i", CONTAINER, "pg_restore", "--list"],
            stdin=source,
            capture_output=True,
            timeout=TIMEOUT_S,
            check=False,
        )
    if result.returncode != 0:
        message = f"pg_restore --list failed: {result.stderr.decode(errors='replace').strip()}"
        raise BackupError(message)
    tables = sum(" TABLE DATA " in line for line in result.stdout.decode(errors="replace").splitlines())
    if tables == 0:
        message = "the dump contains no table data"
        raise BackupError(message)
    return tables


def to_keep(names: list[str]) -> set[str]:
    """Newest KEEP_DAILY dumps plus the newest dump of each of the newest KEEP_MONTHLY months.

    Names sort by time: sortund-YYYYmmdd-HHMMSS.dump.
    """
    newest_first = sorted(names, reverse=True)
    keep = set(newest_first[:KEEP_DAILY])
    months: dict[str, str] = {}
    for name in newest_first:
        months.setdefault(name[len(PREFIX) : len(PREFIX) + 6], name)
    keep.update(sorted(months.values(), reverse=True)[:KEEP_MONTHLY])
    return keep


def rotate() -> list[str]:
    names = [p.name for p in BACKUP_DIR.glob(f"{PREFIX}*{SUFFIX}")]
    keep = to_keep(names)
    removed = sorted(set(names) - keep)
    for name in removed:
        (BACKUP_DIR / name).unlink()
    return removed


def alert(text: str) -> None:
    env = read_env(ENV_FILE)
    token, chat_id = env.get("TELEGRAM_BOT_TOKEN"), env.get("TELEGRAM_CHAT_ID")
    if token and chat_id:
        send(token, chat_id, text)


def main() -> int:
    BACKUP_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
    target = BACKUP_DIR / f"{PREFIX}{stamp}{SUFFIX}"
    partial: Path | None = None
    try:
        partial = dump(target)
        tables = verify(partial)
        partial.rename(target)
    except (BackupError, OSError, subprocess.SubprocessError) as e:
        if partial is not None:
            partial.unlink(missing_ok=True)
        sys.stderr.write(f"{stamp} backup FAILED: {e}\n")
        alert(f"Sortund: database backup failed\n{e}")
        return 1
    removed = rotate()
    size_kb = target.stat().st_size // 1024
    sys.stdout.write(f"{stamp} {target.name} {size_kb} KB, {tables} tables, removed {len(removed)} old\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
