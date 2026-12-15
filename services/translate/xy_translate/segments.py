"""Split request segments into the text the model sees, and put translations back.

Only whitespace is handled here, never markup. Leading and trailing whitespace and every
line break inside a segment are copied to the output unchanged. Each non-blank line is
translated on its own, because the SentencePiece models turn line breaks into spaces.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from .adapters.base import SegmentTranslation

# The characters str.splitlines() breaks on; "\r\n" counts as one break.
_BREAK_RE = re.compile(r"(\r\n|[\n\r\v\f\x1c\x1d\x1e\x85  ])")


@dataclass(frozen=True)
class Slot:
    """A non-blank line: `unit` indexes the text sent to the model."""

    unit: int
    lead: str
    trail: str


Layout = list[str | Slot]


def split_segments(segments: list[str]) -> tuple[list[str], list[Layout]]:
    """Return (units to translate, one layout per segment)."""
    units: list[str] = []
    layouts: list[Layout] = []
    for seg in segments:
        layout: Layout = []
        for k, part in enumerate(_BREAK_RE.split(seg)):
            core = part.strip() if k % 2 == 0 else ""
            if not core:
                layout.append(part)
                continue
            left = part.lstrip()
            layout.append(Slot(len(units), part[: len(part) - len(left)], left[len(left.rstrip()) :]))
            units.append(core)
        layouts.append(layout)
    return units, layouts


def _render(layout: Layout, texts: dict[int, str]) -> str:
    return "".join(p if isinstance(p, str) else p.lead + texts[p.unit] + p.trail for p in layout)


def assemble(segment: str, layout: Layout, results: list[SegmentTranslation]) -> dict[str, Any]:
    """Build the API translation object for one segment."""
    slots = [p for p in layout if isinstance(p, Slot)]
    if not slots:
        return {"text": segment, "alternatives": [], "score": None, "truncated": False}
    rs = {s.unit: results[s.unit] for s in slots}
    text = _render(layout, {u: r.text for u, r in rs.items()})
    n_alt = max(len(r.alternatives) for r in rs.values())
    alternatives = [
        _render(layout, {u: r.alternatives[k] if k < len(r.alternatives) else r.text for u, r in rs.items()})
        for k in range(n_alt)
    ]
    scores = [r.score for r in rs.values()]
    if any(s is None for s in scores):
        score = None
    elif len(scores) == 1:
        score = scores[0]
    else:
        # CTranslate2 scores are per-token averages, so weight each line by its output length.
        weights = [max(1, r.output_tokens) for r in rs.values()]
        score = sum(s * w for s, w in zip(scores, weights, strict=True)) / sum(weights)
    return {
        "text": text,
        "alternatives": alternatives,
        "score": score,
        "truncated": any(r.truncated for r in rs.values()),
    }
