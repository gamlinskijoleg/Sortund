#!/usr/bin/env python3
"""Telegram alerts for the Sortund containers on the server.

Run by cron every 5 minutes (see README, "Logs and alerts"). Each run:
- reads the journal entries written since the previous run (containers use the journald
  log driver) and sends the error lines of the backend, the AI worker and Postgres;
- reports a container that stopped or restarted by itself.

Configuration: ~/sortund/alert.env (chmod 600) with TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.
State (journal cursor, last container status): ~/sortund/alerts-state.json.
Standard library only, so the server needs nothing but python3, journalctl and docker.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

BASE = Path.home() / "sortund"
ENV_FILE = BASE / "alert.env"
STATE_FILE = BASE / "alerts-state.json"

CONTAINERS = ("sortund-backend", "ai-worker", "sortund-postgres")
# journald gives stderr lines priority 3 (err). The backend (NestJS) writes only errors to
# stderr; the worker (uvicorn, ONNX, mpg123) and Postgres also write routine messages there,
# so for them the error lines are picked by their text.
ERROR_PATTERNS: dict[str, re.Pattern[str] | None] = {
    "sortund-backend": None,
    "ai-worker": re.compile(r"\[(ERROR|CRITICAL)\]|^ERROR:|^Traceback|^\w+(Error|Exception):"),
    "sortund-postgres": re.compile(r"\b(ERROR|FATAL|PANIC):"),
}
ERR_PRIORITY = 3
MAX_MESSAGE_CHARS = 3800  # Telegram's limit is 4096
MAX_LINE_CHARS = 400
ANSI = re.compile(r"\x1b\[[0-9;]*m")


class ToolMissingError(RuntimeError):
    def __init__(self, name: str) -> None:
        super().__init__(f"{name} not found on PATH")


def tool(name: str) -> str:
    path = shutil.which(name)
    if path is None:
        raise ToolMissingError(name)
    return path


MIN_QUOTED_LEN = 2


def read_env(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, sep, value = line.partition("=")
        if sep and not key.strip().startswith("#"):
            cleaned = value.strip()
            if len(cleaned) >= MIN_QUOTED_LEN and cleaned[0] == cleaned[-1] and cleaned[0] in ("'", '"'):
                cleaned = cleaned[1:-1]
            values[key.strip()] = cleaned
    return values


def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        # First run: start from now instead of replaying the whole journal.
        return {
            "since": datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S UTC"),
            "containers": {},
        }


def save_state(state: dict) -> None:
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    tmp.replace(STATE_FILE)


def message_text(entry: dict) -> str:
    raw = entry.get("MESSAGE", "")
    if isinstance(raw, list):  # journald stores non-UTF-8 messages as byte arrays
        raw = bytes(raw).decode("utf-8", errors="replace")
    return ANSI.sub("", str(raw)).rstrip()


def is_error(container: str, entry: dict, text: str) -> bool:
    pattern = ERROR_PATTERNS.get(container)
    if pattern is None:
        return int(entry.get("PRIORITY", 6)) <= ERR_PRIORITY
    return bool(pattern.search(text))


def new_error_lines(state: dict) -> list[str]:
    """Error lines since the stored cursor; advances the cursor."""
    base_args = [tool("journalctl"), "--no-pager", "-o", "json"]
    filters = [f"CONTAINER_NAME={name}" for name in CONTAINERS]
    cursor = state.get("cursor")
    if cursor:
        try:
            # Fixed arguments plus the cursor journalctl itself returned.
            out = subprocess.run(  # noqa: S603
                [*base_args, f"--after-cursor={cursor}", *filters],
                capture_output=True,
                text=True,
                check=True,
            ).stdout
        except subprocess.CalledProcessError:
            # Cursor was evicted by journal rotation or corrupted: recover automatically.
            state.pop("cursor", None)
            out = subprocess.run(  # noqa: S603
                [*base_args, "--since=-10min", *filters],
                capture_output=True,
                text=True,
                check=True,
            ).stdout
    else:
        out = subprocess.run(  # noqa: S603
            [*base_args, f"--since={state['since']}", *filters],
            capture_output=True,
            text=True,
            check=True,
        ).stdout

    lines = []
    for raw in out.splitlines():
        entry = json.loads(raw)
        state["cursor"] = entry["__CURSOR"]
        container = entry.get("CONTAINER_NAME", "?")
        text = message_text(entry)
        if text and is_error(container, entry, text):
            lines.append(f"[{container}] {text[:MAX_LINE_CHARS]}")
    return lines


def container_problems(state: dict) -> list[str]:
    """Stopped containers (seen twice in a row, so a running deploy is not reported) and restarts."""
    problems = []
    known = state.setdefault("containers", {})
    docker = tool("docker")
    for name in CONTAINERS:
        result = subprocess.run(  # noqa: S603 — fixed arguments, container names are constants
            [
                docker,
                "inspect",
                "-f",
                "{{.State.Status}} {{.RestartCount}} {{.Id}}",
                name,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        status, restarts, container_id = [*result.stdout.split(), "missing", "0", ""][:3]
        previous = known.get(name, {})
        down = status != "running"
        if down and previous.get("down") and not previous.get("reported"):
            problems.append(f"{name} is {status}")
        # A new container id means a deploy, which starts the restart count from zero again.
        if previous.get("id") == container_id and int(restarts) > int(previous.get("restarts", 0)):
            problems.append(f"{name} restarted by itself (restart #{restarts})")
        known[name] = {
            "down": down,
            "reported": down and bool(previous.get("reported") or previous.get("down")),
            "restarts": int(restarts),
            "id": container_id,
        }
    return problems


def compose(problems: list[str], lines: list[str]) -> str:
    parts = ["Sortund server alert", *(f"• {p}" for p in problems)]
    if lines:
        parts.append(f"{len(lines)} error line(s) in the logs:")
        used = sum(len(p) + 1 for p in parts)
        for i, line in enumerate(lines):
            if used + len(line) + 1 > MAX_MESSAGE_CHARS:
                parts.append(f"… and {len(lines) - i} more (journalctl -p err --since '-10min')")
                break
            parts.append(line)
            used += len(line) + 1
    return "\n".join(parts)


def send(token: str, chat_id: str, text: str) -> None:
    data = urllib.parse.urlencode({"chat_id": chat_id, "text": text, "disable_web_page_preview": "true"})
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    with urllib.request.urlopen(url, data=data.encode(), timeout=20) as response:
        response.read()


def main() -> int:
    env = read_env(ENV_FILE)
    state = load_state()
    lines = new_error_lines(state)
    problems = container_problems(state)
    if lines or problems:
        text = compose(problems, lines)
        token, chat_id = env.get("TELEGRAM_BOT_TOKEN"), env.get("TELEGRAM_CHAT_ID")
        if not token or not chat_id:
            sys.stderr.write(f"TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID missing in alert.env:\n{text}\n")
            return 1
        send(token, chat_id, text)  # state is saved only after a successful send: nothing is lost
    save_state(state)
    return 0


if __name__ == "__main__":
    sys.exit(main())
