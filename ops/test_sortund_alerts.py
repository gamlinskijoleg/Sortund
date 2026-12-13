"""Unit tests for ops/sortund_alerts.py."""

from __future__ import annotations

import json
import subprocess
from typing import TYPE_CHECKING

import sortund_alerts

if TYPE_CHECKING:
    from pathlib import Path

    import pytest


def test_read_env_strips_quotes(tmp_path: Path) -> None:
    env_file = tmp_path / "alert.env"
    env_file.write_text(
        "# comment\nTELEGRAM_BOT_TOKEN=\"123:abc\"\nTELEGRAM_CHAT_ID='999'\nPLAIN=hello\n",
        encoding="utf-8",
    )
    assert sortund_alerts.read_env(env_file) == {
        "TELEGRAM_BOT_TOKEN": "123:abc",
        "TELEGRAM_CHAT_ID": "999",
        "PLAIN": "hello",
    }


def test_new_error_lines_recovers_from_stale_cursor(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[list[str]] = []
    entry = json.dumps(
        {
            "__CURSOR": "s=fresh-cursor",
            "CONTAINER_NAME": "sortund-backend",
            "PRIORITY": "3",
            "MESSAGE": "boom",
        }
    )

    def fake_run(args: list[str], **_kwargs: object) -> subprocess.CompletedProcess[str]:
        calls.append(args)
        if any(a.startswith("--after-cursor=") for a in args):
            raise subprocess.CalledProcessError(1, args, stderr="Invalid cursor")
        return subprocess.CompletedProcess(args, 0, stdout=f"{entry}\n", stderr="")

    monkeypatch.setattr(sortund_alerts, "tool", lambda name: name)
    monkeypatch.setattr(sortund_alerts.subprocess, "run", fake_run)

    state = {"cursor": "s=stale-rotated-cursor", "containers": {}}
    lines = sortund_alerts.new_error_lines(state)

    assert lines == ["[sortund-backend] boom"]
    assert state["cursor"] == "s=fresh-cursor"
    assert len(calls) == 2
    assert "--since=-10min" in calls[1]
