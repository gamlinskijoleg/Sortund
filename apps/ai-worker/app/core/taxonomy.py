"""Label vocabularies: zero-shot hypotheses for lyric themes, pitch-class names for keys."""

THEME_HYPOTHESES: dict[str, str] = {
    "love": "love and relationships",
    "heartbreak": "heartbreak and breakup",
    "party": "partying and dancing",
    "friendship": "friendship",
    "freedom": "freedom and independence",
    "struggle": "struggle and hardship",
    "war": "war and conflict",
    "homeland": "homeland and patriotism",
    "nature": "nature",
    "nostalgia": "nostalgia and memories",
    "success": "money, fame and success",
    "faith": "faith and spirituality",
    "society": "society and politics",
    "loneliness": "loneliness",
    "self-confidence": "self-confidence",
}

# ── Genres for the zero-shot text prior (by artist and title) ───────────────
# Keys must match the labels of the trained genre classifier.

PITCH_CLASSES: tuple[str, ...] = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
