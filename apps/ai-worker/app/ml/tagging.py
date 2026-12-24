"""Pure functions that turn model outputs into labelled tags with confidences."""

from dataclasses import dataclass

from app.core.settings import settings
from app.schemas.analysis import LabelScore, Tag


@dataclass
class Detections:
    """Everything the analysis detected for one track, before thresholds are applied."""

    genre: LabelScore | None
    styles: list[LabelScore]
    moods: list[LabelScore]
    instruments: list[LabelScore]
    vocal: LabelScore | None
    language: LabelScore | None
    themes: list[LabelScore]


def _round(value: float) -> float:
    return round(float(value), 3)


def ranked(scores: dict[str, float], threshold: float = 0.0, limit: int = 3) -> list[LabelScore]:
    items = sorted(scores.items(), key=lambda kv: kv[1], reverse=True)
    return [LabelScore(label=k, confidence=_round(v)) for k, v in items if v >= threshold][:limit]


def build_tags(detections: Detections, threshold: float | None = None) -> list[Tag]:
    """Flattens all detections into one tag list, dropping those below the confidence threshold."""
    threshold = settings.TAG_THRESHOLD if threshold is None else threshold
    tags: list[Tag] = []

    def add(item: LabelScore | None, category: str, min_conf: float) -> None:
        if item and item.confidence >= min_conf and not any(t.label == item.label for t in tags):
            tags.append(Tag(label=item.label, category=category, confidence=item.confidence))

    add(detections.genre, "genre", threshold)
    for s in detections.styles:
        add(s, "style", settings.STYLE_THRESHOLD)
    for m in detections.moods:
        add(m, "mood", threshold * 0.6)
    for i in detections.instruments:
        add(i, "instrument", settings.INSTRUMENT_THRESHOLD)
    add(detections.vocal, "vocal", threshold)
    add(detections.language, "language", threshold)
    for t in detections.themes:
        add(t, "theme", settings.THEME_THRESHOLD)
    return tags
