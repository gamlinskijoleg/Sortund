"""Scores benchmark runs (data/benchmark/runs/NAME.jsonl) against the hand labels, side by side.

uv run python -m scripts.score_benchmark v2-baseline v3-lyrics [--split dev] [--untuned]
"""

from __future__ import annotations

import argparse
import re
import statistics
from collections.abc import Callable

from scripts.benchmark import LABELS, RUNS, read_jsonl, split_of

Label = dict
Result = dict


def _norm(text: str | None) -> str:
    text = re.sub(r"\(.*?\)|\[.*?\]|feat\..*|ft\..*", "", (text or "").casefold().replace("&", "and"))
    return re.sub(r"[\W_]+", "", text)


def same_name(a: str | None, b: str | None) -> bool:
    a, b = _norm(a), _norm(b)
    return bool(a and b) and (a == b or a in b or b in a)


_ALIAS = re.compile(r"\(([^)]*)\)")
_CREDITS = re.compile(r",|&|;|/|\s+(?:feat\.?|ft\.?|x|with)\s+", re.IGNORECASE)


def _label_names(label: str | None) -> list[str]:
    """A labelled name and the alias it gives in parentheses: "放課後ティータイム (Ho-kago Tea Time)"."""
    return [label, *_ALIAS.findall(label)] if label else []


def same_title(label: str | None, result: str | None) -> bool:
    return any(same_name(name, result) for name in _label_names(label))


def same_artist(label: str | None, result: str | None) -> bool:
    """The labelled artist, its alias or one of its credited artists is among the result's credited artists
    ("PVRIS & MIYAVI" for "Miyavi, PVRIS")."""
    labelled = [part for name in _label_names(label) for part in (name, *_CREDITS.split(name))]
    found = [result, *_CREDITS.split(result)] if result else []
    return any(same_name(a, b) for a in labelled for b in found)


def labelled_year(g: Label) -> bool:
    return bool(g["year"]) and g["year_basis"] in ("known", "checked")


def sung(g: Label) -> bool:
    return g["vocal"] not in (None, "instrumental") and g["language"] not in (None, "instrumental")


def top_theme(p: Result) -> str | None:
    return p["themes"][0][0] if p.get("themes") else None


# (name, which labelled tracks count, whether the result is right; None: the check does not apply)
Check = tuple[str, Callable[[Label], bool], Callable[[Label, Result], bool | None]]
CHECKS: list[Check] = [
    (
        "identity: artist and title",
        lambda g: bool(g["artist"] and g["title"]) and g["confidence"] != "low",
        lambda g, p: same_artist(g["artist"], p.get("artist")) and same_title(g["title"], p.get("title")),
    ),
    ("year: found", labelled_year, lambda _g, p: p.get("year") is not None),
    ("year: exact", labelled_year, lambda g, p: p.get("year") == g["year"]),
    (
        "year: within one year",
        labelled_year,
        lambda g, p: p.get("year") is not None and abs(p["year"] - g["year"]) <= 1,
    ),
    ("genre: main", lambda g: bool(g["genre"]), lambda g, p: p.get("genre") == g["genre"]),
    ("genre: main or second", lambda g: bool(g["genre"]), lambda g, p: p.get("genre") in (g["genre"], g["genre_also"])),
    (
        "genre: same, untrained tracks",
        lambda g: bool(g["genre"]) and g["genre_split"] != "train",
        lambda g, p: p.get("genre") in (g["genre"], g["genre_also"]),
    ),
    (
        "vocal: vocal or instrumental",
        lambda g: bool(g["vocal"]),
        lambda g, p: (p.get("vocal") == "instrumental") == (g["vocal"] == "instrumental"),
    ),
    ("vocal: label", lambda g: bool(g["vocal"]), lambda g, p: p.get("vocal") in (g["vocal"], g["vocal_also"])),
    ("vocal: gender not named", lambda g: g["vocal"] in ("male", "female"), lambda _g, p: p.get("vocal") == "vocal"),
    (
        "vocal: gender right when named",
        lambda g: g["vocal"] in ("male", "female"),
        lambda g, p: p.get("vocal") == g["vocal"] if p.get("vocal") in ("male", "female") else None,
    ),
    ("lyrics: found", sung, lambda _g, p: bool(p.get("lyrics"))),
    ("lyrics: found, Ukrainian", lambda g: sung(g) and g["language"] == "uk", lambda _g, p: bool(p.get("lyrics"))),
    ("language", lambda g: bool(g["language"]), lambda g, p: p.get("language") == g["language"]),
    ("themes: top theme right", lambda g: bool(g["themes"]), lambda g, p: top_theme(p) in g["themes"]),
    ("themes: on songs with none labelled", lambda g: not g["themes"] and sung(g), lambda _g, p: bool(p.get("themes"))),
]


def score(labels: dict[str, Label], run: dict[str, Result], files: list[str], check: Check) -> str:
    _, counts, right = check
    hits = total = 0
    for f in files:
        g, p = labels[f], run.get(f)
        if p is None or "error" in p or not counts(g):
            continue
        ok = right(g, p)
        if ok is None:  # the check does not apply to this result
            continue
        total += 1
        hits += bool(ok)
    return f"{100 * hits / total:5.1f}% ({hits}/{total})" if total else "-"


GUITARS = {"electric guitar", "acoustic guitar", "bass guitar"}


def _shown(result: Result, field: str, gold: set[str]) -> set[str]:
    shown = {x[0] if isinstance(x, list | tuple) else x for x in result.get(field) or []}
    if field == "instruments" and "guitar" in shown:  # the generic class counts for whichever guitar is there
        shown = (shown - {"guitar"}) | (gold & GUITARS or {"guitar"})
    return shown


def set_f1(labels: dict[str, Label], run: dict[str, Result], files: list[str], field: str) -> str:
    """Micro F1 of a multi-label field. Themes count on songs with labelled themes; moods and instruments on
    every track labelled by ear (an empty list means none fits)."""
    tp = fp = fn = 0
    for f in files:
        gold, result = labels[f].get(field), run.get(f)
        if gold is None or (field == "themes" and not gold) or result is None or "error" in result:
            continue
        shown = _shown(result, field, set(gold))
        tp, fp, fn = tp + len(shown & set(gold)), fp + len(shown - set(gold)), fn + len(set(gold) - shown)
    precision, recall = tp / max(tp + fp, 1), tp / max(tp + fn, 1)
    return f"{2 * precision * recall / max(precision + recall, 1e-9):.2f}" if tp + fp + fn else "-"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("runs", nargs="+")
    parser.add_argument("--split", choices=("dev", "test", "all"), default="dev")
    parser.add_argument("--untuned", action="store_true", help="leave out tracks used in earlier tuning")
    args = parser.parse_args()
    labels = {row["file"]: row for row in read_jsonl(LABELS)}
    runs = {name: {row["file"]: row for row in read_jsonl(RUNS / f"{name}.jsonl")} for name in args.runs}
    files = [f for f in labels if (args.split == "all" or split_of(f) == args.split)]
    files = [f for f in files if all(f in run for run in runs.values()) and not (args.untuned and labels[f]["tuned"])]
    print(f"{len(files)} tracks ({args.split}{', untuned' if args.untuned else ''})")
    print(f"{'':38}" + "".join(f"{name:>24}" for name in runs))
    for check in CHECKS:
        print(f"{check[0]:38}" + "".join(f"{score(labels, run, files, check):>24}" for run in runs.values()))
    for field in ("themes", "moods", "instruments"):
        print(f"{field + ': F1':38}" + "".join(f"{set_f1(labels, run, files, field):>24}" for run in runs.values()))
    for name, run in runs.items():
        ms = sorted(run[f]["processing_ms"] for f in files if run[f].get("processing_ms"))
        if ms:
            print(
                f"time {name}: median {statistics.median(ms) / 1000:.1f} s, p90 {ms[int(0.9 * len(ms))] / 1000:.1f} s"
            )


if __name__ == "__main__":
    main()
