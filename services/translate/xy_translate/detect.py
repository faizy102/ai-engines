"""Language identification with py3langid (BSD-3-Clause), mapped to canonical codes."""

from __future__ import annotations

import threading
from typing import Any

from . import languages as L

_identifier: Any = None
_init_lock = threading.Lock()

# py3langid labels that are not languages.
_NON_LANGUAGE = frozenset({"zxx", "und"})


def _get_identifier() -> Any:
    global _identifier
    if _identifier is None:
        with _init_lock:
            if _identifier is None:
                from py3langid.langid import MODEL_FILE, LanguageIdentifier

                _identifier = LanguageIdentifier.from_model_file(MODEL_FILE, norm_probs=True)
    return _identifier


def _canonical_label(label: str) -> str:
    return L.try_canonical(label) or label


def supported_languages() -> list[str]:
    return sorted({_canonical_label(lbl) for lbl in _get_identifier().labels if lbl not in _NON_LANGUAGE})


def detect(texts: list[str], candidates: list[str] | None = None) -> list[dict[str, Any]]:
    """Return one ``{language, confidence}`` per text.

    Probabilities are py3langid's normalized probabilities; with ``candidates`` they are
    renormalized over the candidate languages only. Empty/whitespace-only text gives
    ``{"language": None, "confidence": 0.0}``; so does text with no linguistic content.
    Raises ValueError if none of the candidates is known to the detector.
    """
    ident = _get_identifier()
    allowed: set[str] | None = None
    if candidates:
        wanted = {L.base_language(c) for c in candidates}
        allowed = {lbl for lbl in ident.labels if _canonical_label(lbl).split("-")[0] in wanted}
        if not allowed:
            raise ValueError(
                "none of the candidate languages is supported by the detector; supported: "
                + ", ".join(supported_languages())
            )
    results: list[dict[str, Any]] = []
    for text in texts:
        if not text or not text.strip():
            results.append({"language": None, "confidence": 0.0})
            continue
        ranked = ident.rank(text)  # [(label, prob)], best first, one per label
        if allowed is not None:
            ranked = [(lbl, p) for lbl, p in ranked if lbl in allowed]
            total = sum(p for _, p in ranked)
            if total <= 0:
                results.append({"language": None, "confidence": 0.0})
                continue
            ranked = [(lbl, p / total) for lbl, p in ranked]
        label, prob = ranked[0]
        if label in _NON_LANGUAGE:
            results.append({"language": None, "confidence": 0.0})
            continue
        results.append({"language": _canonical_label(label), "confidence": round(float(prob), 4)})
    return results
