"""Adapter interface for translation model families.

An adapter knows how to (1) describe what an installed model supports
(``inspect`` at install time, ``languages``/``pairs`` afterwards), (2) load and
unload it, and (3) translate a batch of plain-text segments between two canonical
language codes. Everything model-specific (language tokens, tokenization) stays here.
"""

from __future__ import annotations

import json
import math
import threading
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar


class UnsupportedLanguageError(ValueError):
    code = "UNSUPPORTED_LANGUAGE"


class UnsupportedPairError(ValueError):
    code = "UNSUPPORTED_PAIR"


@dataclass(frozen=True)
class TranslateOptions:
    beam_size: int = 2
    num_hypotheses: int = 1
    max_decoding_length: int | None = None
    max_input_tokens: int = 256
    max_batch_size: int = 16


@dataclass
class SegmentTranslation:
    text: str
    alternatives: list[str] = field(default_factory=list)
    score: float | None = None
    truncated: bool = False
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass
class LanguageInfo:
    """What an installed model supports, as stored in meta.json."""

    languages: list[str]
    pairs: list[dict[str, str]] | None  # None = any-to-any among languages
    lang_tokens: dict[str, str] = field(default_factory=dict)  # canonical -> model token
    extra: dict[str, Any] = field(default_factory=dict)


def _format_list(items: list[str], limit: int = 60) -> str:
    if len(items) <= limit:
        return ", ".join(items)
    return ", ".join(items[:limit]) + f", ... ({len(items)} total)"


def check_pair(languages: list[str], pairs: list[dict[str, str]] | None, source: str, target: str) -> None:
    """Raise UnsupportedLanguageError/UnsupportedPairError with a helpful message."""
    if source == target:
        raise UnsupportedPairError(f"source_lang and target_lang are the same ({source})")
    if pairs is None:
        for role, code in (("source_lang", source), ("target_lang", target)):
            if code not in languages:
                raise UnsupportedLanguageError(
                    f"{role} {code!r} is not supported by this model; supported languages: "
                    f"{_format_list(sorted(languages))}"
                )
        return
    if any(p["source"] == source and p["target"] == target for p in pairs):
        return
    sources = sorted({p["source"] for p in pairs})
    targets = sorted({p["target"] for p in pairs})
    if source not in sources:
        raise UnsupportedLanguageError(
            f"source_lang {source!r} is not supported by this model; supported source languages: "
            f"{_format_list(sources)}"
        )
    if target not in targets:
        raise UnsupportedLanguageError(
            f"target_lang {target!r} is not supported by this model; supported target languages: "
            f"{_format_list(targets)}"
        )
    listed = [f"{p['source']}->{p['target']}" for p in pairs]
    raise UnsupportedPairError(
        f"pair {source}->{target} is not supported by this model; supported pairs: {_format_list(listed)}"
    )


class Adapter(ABC):
    """Base class for a model family. Subclasses must be safe to call from threads."""

    family: ClassVar[str] = ""

    def __init__(self, model_dir: Path, meta: dict[str, Any], *, intra_threads: int = 2, inter_threads: int = 1):
        self.model_dir = Path(model_dir)
        self.meta = meta
        self.intra_threads = intra_threads
        self.inter_threads = inter_threads

    # --- description ---------------------------------------------------------------
    def languages(self) -> list[str]:
        return list(self.meta.get("languages") or [])

    def pairs(self) -> list[dict[str, str]] | None:
        return self.meta.get("pairs")

    def check_pair(self, source: str, target: str) -> None:
        check_pair(self.languages(), self.pairs(), source, target)

    @classmethod
    @abstractmethod
    def inspect(cls, model_dir: Path, repo: str) -> LanguageInfo:
        """Describe a freshly converted model directory (called by the installer)."""

    # --- lifecycle -------------------------------------------------------------------
    @abstractmethod
    def load(self) -> None: ...

    @abstractmethod
    def unload(self) -> None: ...

    # --- translation -----------------------------------------------------------------
    @abstractmethod
    def translate(
        self, batch: list[str], source: str, target: str, options: TranslateOptions
    ) -> list[SegmentTranslation]:
        """Translate non-empty, already stripped segments. Same length/order as batch."""


# ------------------------------------------------------------------------------------
# CTranslate2 sequence-to-sequence models with SentencePiece tokenization
# ------------------------------------------------------------------------------------

_SPIECE = "▁"


def default_max_decoding_length(max_source_tokens: int, cap: int = 512) -> int:
    """Per-batch decoding budget: proportional to the longest input, capped."""
    return max(16, min(cap, math.ceil(max_source_tokens * 2) + 16))


def read_vocabulary(model_dir: Path, side: str = "source") -> list[str]:
    """Read the CTranslate2 vocabulary (shared or per side) of a converted model."""
    model_dir = Path(model_dir)
    for name in ("shared_vocabulary.json", f"{side}_vocabulary.json"):
        path = model_dir / name
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    for name in ("shared_vocabulary.txt", f"{side}_vocabulary.txt"):
        path = model_dir / name
        if path.exists():
            return path.read_text(encoding="utf-8").splitlines()
    raise FileNotFoundError(f"no CTranslate2 vocabulary found in {model_dir}")


class SentencePieceCodec:
    """Encode with one SentencePiece model, decode with another (Marian) or the same."""

    def __init__(self, encode_model: Path, decode_model: Path | None = None):
        import sentencepiece as spm

        self._enc = spm.SentencePieceProcessor(model_file=str(encode_model))
        self._dec = (
            self._enc
            if decode_model is None or Path(decode_model) == Path(encode_model)
            else spm.SentencePieceProcessor(model_file=str(decode_model))
        )

    def encode(self, text: str) -> list[str]:
        return self._enc.encode(text, out_type=str)

    def decode(self, pieces: list[str]) -> str:
        if not pieces:
            return ""
        unk = self._dec.unk_id()
        if all(self._dec.piece_to_id(p) != unk for p in pieces):
            return self._dec.decode_pieces(pieces).strip()
        # Pieces unknown to the decoder model: plain SentencePiece detokenization.
        return "".join(pieces).replace(_SPIECE, " ").strip()


@dataclass
class _Encoded:
    tokens: list[str]
    truncated: bool


class CT2Seq2SeqAdapter(Adapter):
    """Shared logic for CTranslate2 encoder-decoder models.

    Subclasses provide ``_codec()``, ``_source_affixes()`` and ``_target_prefix()``.
    Tokenization is done with SentencePiece directly (no transformers import at
    runtime), so special tokens written inside a segment (``</s>``, ``__en__``) are
    treated as plain text and cannot inject control tokens.
    """

    special_tokens: ClassVar[frozenset[str]] = frozenset({"<s>", "</s>", "<pad>", "<unk>"})

    def __init__(self, model_dir: Path, meta: dict[str, Any], **kwargs: Any):
        super().__init__(model_dir, meta, **kwargs)
        self._translator: Any = None
        self._codec_obj: SentencePieceCodec | None = None
        self._lock = threading.Lock()

    # --- hooks -----------------------------------------------------------------------
    @abstractmethod
    def _make_codec(self) -> SentencePieceCodec: ...

    @abstractmethod
    def _source_affixes(self, source: str, target: str) -> tuple[list[str], list[str]]:
        """(prefix tokens, suffix tokens) around the source pieces."""

    def _target_prefix(self, source: str, target: str) -> list[str] | None:
        return None

    def _is_special(self, token: str) -> bool:
        return token in self.special_tokens

    # --- lifecycle -------------------------------------------------------------------
    def load(self) -> None:
        import ctranslate2

        with self._lock:
            if self._translator is not None:
                return
            codec = self._make_codec()
            translator = ctranslate2.Translator(
                str(self.model_dir),
                device="cpu",
                compute_type="int8",
                intra_threads=self.intra_threads,
                inter_threads=self.inter_threads,
            )
            self._codec_obj = codec
            self._translator = translator

    def unload(self) -> None:
        with self._lock:
            # Drop references only: a translate call that already holds them finishes
            # normally and the memory is freed when it returns.
            self._translator = None
            self._codec_obj = None

    @property
    def loaded(self) -> bool:
        return self._translator is not None

    # --- translation -----------------------------------------------------------------
    def _encode(self, codec: SentencePieceCodec, text: str, source: str, target: str, limit: int) -> _Encoded:
        prefix, suffix = self._source_affixes(source, target)
        pieces = codec.encode(text)
        room = max(1, limit - len(prefix) - len(suffix))
        truncated = len(pieces) > room
        if truncated:
            pieces = pieces[:room]
        return _Encoded(prefix + pieces + suffix, truncated)

    def _decode(self, codec: SentencePieceCodec, tokens: list[str], prefix_len: int) -> tuple[str, int]:
        body = tokens[prefix_len:]
        pieces = [t for t in body if not self._is_special(t)]
        return codec.decode(pieces), len(body)

    def translate(
        self, batch: list[str], source: str, target: str, options: TranslateOptions
    ) -> list[SegmentTranslation]:
        translator, codec = self._translator, self._codec_obj
        if translator is None or codec is None:
            raise RuntimeError("model is not loaded")
        self.check_pair(source, target)
        limit = options.max_input_tokens
        encoded = [self._encode(codec, text, source, target, limit) for text in batch]
        prefix = self._target_prefix(source, target)
        prefix_len = len(prefix) if prefix else 0
        num_hyp = max(1, options.num_hypotheses)
        beam = max(options.beam_size, num_hyp)

        results: list[SegmentTranslation | None] = [None] * len(batch)
        order = sorted(range(len(batch)), key=lambda i: len(encoded[i].tokens))
        step = max(1, options.max_batch_size)
        for start in range(0, len(order), step):
            idx = order[start : start + step]
            src_tokens = [encoded[i].tokens for i in idx]
            longest = max(len(t) for t in src_tokens)
            max_dec = options.max_decoding_length or default_max_decoding_length(longest)
            out = translator.translate_batch(
                src_tokens,
                target_prefix=[prefix] * len(idx) if prefix else None,
                beam_size=beam,
                num_hypotheses=num_hyp,
                max_batch_size=len(idx),
                max_input_length=limit,
                max_decoding_length=max_dec + prefix_len,
                return_scores=True,
            )
            for i, res in zip(idx, out, strict=True):
                decoded = [self._decode(codec, hyp, prefix_len) for hyp in res.hypotheses]
                scores = list(res.scores or [])
                text, n_out = decoded[0] if decoded else ("", 0)
                results[i] = SegmentTranslation(
                    text=text,
                    alternatives=[d[0] for d in decoded[1:]],
                    score=float(scores[0]) if scores else None,
                    truncated=encoded[i].truncated,
                    input_tokens=len(encoded[i].tokens),
                    output_tokens=n_out,
                )
        return [r for r in results if r is not None]
