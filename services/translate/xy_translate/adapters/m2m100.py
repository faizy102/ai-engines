"""M2M100 (facebook/m2m100_418M, facebook/m2m100_1.2B): many-to-many, 100 languages.

Source: ``__src__`` + SentencePiece pieces + ``</s>``; target prefix ``[__tgt__]``;
the first output token (the target language token) is dropped when decoding.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, ClassVar

from .. import languages as L
from .base import CT2Seq2SeqAdapter, LanguageInfo, SentencePieceCodec, read_vocabulary

_LANG_TOKEN_RE = re.compile(r"^__([a-z]{2,3})__$")
_MADEUP_RE = re.compile(r"^madeupword\d+$")


class M2M100Adapter(CT2Seq2SeqAdapter):
    family: ClassVar[str] = "m2m100"
    spm_file: ClassVar[str] = "sentencepiece.bpe.model"

    def __init__(self, model_dir: Path, meta: dict[str, Any], **kwargs: Any):
        super().__init__(model_dir, meta, **kwargs)
        self._lang_tokens: dict[str, str] = dict(meta.get("lang_tokens") or {})
        self._token_set = frozenset(self._lang_tokens.values())

    @classmethod
    def inspect(cls, model_dir: Path, repo: str) -> LanguageInfo:
        vocab = read_vocabulary(model_dir)
        codes = [m.group(1) for t in vocab if (m := _LANG_TOKEN_RE.match(t))]
        known = set(L.M2M100_CODES)
        # Only accept __xx__ tokens that are real language codes of this family.
        codes = [c for c in codes if c in known] or [c for c in codes]
        if not codes:
            raise ValueError("no __xx__ language tokens found in the model vocabulary")
        token_map = L.m2m100_token_map(codes)
        return LanguageInfo(languages=sorted(token_map), pairs=None, lang_tokens=token_map)

    def _make_codec(self) -> SentencePieceCodec:
        return SentencePieceCodec(self.model_dir / "tokenizer" / self.spm_file)

    def _is_special(self, token: str) -> bool:
        return token in self.special_tokens or token in self._token_set or bool(_MADEUP_RE.match(token))

    def _source_affixes(self, source: str, target: str) -> tuple[list[str], list[str]]:
        return [self._lang_tokens[source]], ["</s>"]

    def _target_prefix(self, source: str, target: str) -> list[str] | None:
        return [self._lang_tokens[target]]
