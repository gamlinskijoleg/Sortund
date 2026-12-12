"""Fail CI on known vulnerabilities in what the server runs (used by .github/workflows/pipeline.yml).

Usage: audit-deps.py node|python

node    `pnpm audit --prod`, backend only. The frontend's findings are all in Expo's build tooling
        (@expo/cli and its dependencies), which never ships in the APK. High and critical fail the
        job, low and moderate are printed as warnings.
python  pip-audit over the worker's locked runtime dependencies (`uv export --no-dev`). OSV reports
        give no severity, so every finding fails the job.

An advisory with no patched version yet can be accepted by putting its id (GHSA-..., PYSEC-...,
CVE-...) into the AUDIT_IGNORE environment variable (comma-separated); say why in the workflow.
If the audit service cannot be reached, the step only warns: an outage is not a vulnerability.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKER = ROOT / "apps" / "ai-worker"
NODE_IMPORTER = "apps__backend"  # how pnpm audit names apps/backend in dependency paths
BLOCKING = {"high", "critical"}
PIP_AUDIT = "pip-audit==2.10.1"
ATTEMPTS = 3
TIMEOUT_S = 600


@dataclass(frozen=True)
class Finding:
    package: str
    version: str
    severity: str
    ids: tuple[str, ...]
    title: str
    fixed_in: str

    @property
    def blocking(self) -> bool:
        return self.severity in BLOCKING


def tool(name: str) -> str:
    """Full path of a program on PATH (pnpm is pnpm.cmd on Windows)."""
    path = shutil.which(name)
    if path is None:
        msg = f"{name} is not on PATH"
        raise FileNotFoundError(msg)
    return path


def run(cmd: list[str], cwd: Path) -> str:
    return subprocess.run(  # noqa: S603 - fixed argument lists defined in this file
        [tool(cmd[0]), *cmd[1:]], cwd=cwd, capture_output=True, text=True, timeout=TIMEOUT_S, check=False
    ).stdout


def load_json(cmd: list[str], cwd: Path) -> dict[str, object] | None:
    """Run an audit command until it prints a JSON object (pnpm audit sometimes prints nothing)."""
    for _ in range(ATTEMPTS):
        try:
            data = json.loads(run(cmd, cwd))
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict):
            return data
    return None


def as_dict(value: object) -> dict[str, object]:
    return value if isinstance(value, dict) else {}


def as_list(value: object) -> list[object]:
    return value if isinstance(value, list) else []


def text(value: object) -> str:
    return value if isinstance(value, str) else ""


def node_findings() -> list[Finding] | None:
    report = load_json(["pnpm", "audit", "--prod", "--json"], ROOT)
    if report is None:
        return None
    findings = []
    for advisory in as_dict(report.get("advisories")).values():
        adv = as_dict(advisory)
        hits = [as_dict(f) for f in as_list(adv.get("findings"))]
        backend = [f for f in hits if any(text(p).startswith(NODE_IMPORTER + ">") for p in as_list(f.get("paths")))]
        if not backend:
            continue
        ids = tuple(i for i in (text(adv.get("github_advisory_id")), *map(text, as_list(adv.get("cves")))) if i)
        findings.append(
            Finding(
                package=text(adv.get("module_name")),
                version=", ".join(sorted({text(f.get("version")) for f in backend})),
                severity=text(adv.get("severity")),
                ids=ids,
                title=text(adv.get("title")),
                fixed_in=text(adv.get("patched_versions")),
            )
        )
    return findings


def python_findings() -> list[Finding] | None:
    with tempfile.TemporaryDirectory() as tmp:
        requirements = Path(tmp) / "requirements.txt"
        export = ["uv", "export", "--no-dev", "--no-hashes", "--frozen", "--quiet", "-o", str(requirements)]
        subprocess.run([tool(export[0]), *export[1:]], cwd=WORKER, check=True, timeout=TIMEOUT_S)  # noqa: S603 - same
        audit = ["uvx", PIP_AUDIT, "-r", str(requirements), "--no-deps", "--disable-pip", "--format", "json"]
        report = load_json(audit, WORKER)
    if report is None:
        return None
    findings = []
    for dependency in as_list(report.get("dependencies")):
        dep = as_dict(dependency)
        for vulnerability in as_list(dep.get("vulns")):
            vuln = as_dict(vulnerability)
            ids = tuple(i for i in (text(vuln.get("id")), *map(text, as_list(vuln.get("aliases")))) if i)
            findings.append(
                Finding(
                    package=text(dep.get("name")),
                    version=text(dep.get("version")),
                    severity="unknown",
                    ids=ids,
                    title=text(vuln.get("description")).split("\n", 1)[0][:120],
                    fixed_in=", ".join(map(text, as_list(vuln.get("fix_versions")))) or "none",
                )
            )
    return findings


def cell(value: str) -> str:
    return value.replace("|", "\\|").replace("\n", " ")


def report(name: str, findings: list[Finding], *, any_blocks: bool) -> int:
    ignored = {i.strip() for i in os.environ.get("AUDIT_IGNORE", "").split(",") if i.strip()}
    active = [f for f in findings if not ignored.intersection(f.ids)]
    failing = [f for f in active if any_blocks or f.blocking]
    lines = [f"### Dependency audit: {name}", ""]
    if active:
        lines += [
            "| Package | Version | Severity | Advisory | Fixed in | Title |",
            "| --- | --- | --- | --- | --- | --- |",
        ]
        lines += [
            f"| {f.package} | {f.version} | {f.severity} | {', '.join(f.ids)} | {f.fixed_in} | {cell(f.title)} |"
            for f in active
        ]
    else:
        lines.append("No known vulnerabilities.")
    skipped = len(findings) - len(active)
    if skipped:
        lines += ["", f"{skipped} finding(s) accepted through AUDIT_IGNORE."]
    summary = "\n".join(lines) + "\n"
    sys.stdout.write(summary)
    if path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(path).open("a", encoding="utf-8") as fh:
            fh.write(summary + "\n")
    for f in active:
        level = "error" if f in failing else "warning"
        sys.stdout.write(f"::{level}::{name}: {f.package} {f.version} {f.severity} {', '.join(f.ids)}\n")
    return 1 if failing else 0


def main() -> int:
    target = sys.argv[1] if len(sys.argv) > 1 else ""
    if target == "node":
        findings, name, any_blocks = node_findings(), "backend (pnpm)", False
    elif target == "python":
        findings, name, any_blocks = python_findings(), "AI worker (uv)", True
    else:
        sys.stderr.write(__doc__ or "")
        return 2
    if findings is None:
        sys.stdout.write(f"::warning::{name}: the audit service gave no report, dependencies were not checked\n")
        return 0
    return report(name, findings, any_blocks=any_blocks)


if __name__ == "__main__":
    sys.exit(main())
