"""OPUS-MT / Marian (Helsinki-NLP/opus-mt-{src}-{tgt}).

Bilingual models: the pair comes from the repo name. Multi-target models (e.g.
``opus-mt-en-ROMANCE``, ``opus-mt-en-zh``) have ``>>xx<<`` tokens in their vocabulary;
the token for the requested target is prepended to the source. Multi-source group
names (``ROMANCE`` as a source) are expanded from tokenizer_config.json / the model
card when they list the languages, otherwise the group name is kept as the source code.
Source pieces use source.spm, output is detokenized with target.spm.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, ClassVar

from .. import languages as L
from .base import CT2Seq2SeqAdapter, LanguageInfo, SentencePieceCodec, read_vocabulary

_SRC_LINE_RE = re.compile(r"^\s*[*-]\s*source languages?(?:\(s\))?\s*:\s*(.+?)\s*$", re.I | re.M)


def _split_codes(raw: str) -> list[str]:
    return [c for c in re.split(r"[\s,+]+", raw.strip()) if c]


def _declared_sources(tokenizer_dir: Path) -> list[str]:
    """Source languages listed by tokenizer_config.json or README.md (raw codes)."""
    cfg_path = tokenizer_dir / "tokenizer_config.json"
    if cfg_path.exists():
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            cfg = {}
        src = cfg.get("source_lang")
        if isinstance(src, str) and "+" in src:
            return _split_codes(src)
    readme = tokenizer_dir / "README.md"
    if readme.exists():
        m = _SRC_LINE_RE.search(readme.read_text(encoding="utf-8", errors="replace"))
        if m:
            codes = _split_codes(m.group(1))
            if len(codes) > 1:
                return codes
    return []


class MarianAdapter(CT2Seq2SeqAdapter):
    family: ClassVar[str] = "marian"

    def __init__(self, model_dir: Path, meta: dict[str, Any], **kwargs: Any):
        super().__init__(model_dir, meta, **kwargs)
        # canonical target -> >>xx<< token (empty for bilingual models)
        self._lang_tokens: dict[str, str] = dict(meta.get("lang_tokens") or {})

    @classmethod
    def inspect(cls, model_dir: Path, repo: str) -> LanguageInfo:
        model_dir = Path(model_dir)
        src_part, tgt_part = L.parse_opus_repo(repo)
        tokenizer_dir = model_dir / "tokenizer"

        declared = _declared_sources(tokenizer_dir)
        raw_sources = declared or L.split_language_group(src_part)
        sources = L.dedupe(L.strip_region(c) for c in (L.try_canonical(s) for s in raw_sources) if c)
        if not sources:
            sources = [src_part.lower()]

        vocab = read_vocabulary(model_dir, "source")
        lang_tokens = [t for t in vocab if t.startswith(">>") and t.endswith("<<")]
        token_map = L.marian_token_map(lang_tokens)
        if token_map:
            targets = list(token_map)
        else:
            targets = L.dedupe(c for c in (L.try_canonical(t) for t in L.split_language_group(tgt_part)) if c)
            if not targets:
                targets = [tgt_part.lower()]

        pairs = [{"source": s, "target": t} for s in sources for t in targets if s != t]
        langs = sorted(set(sources) | set(targets))
        return LanguageInfo(
            languages=langs,
            pairs=pairs,
            lang_tokens=token_map,
            extra={"multi_target": bool(token_map), "multi_source": len(sources) > 1},
        )

    def _make_codec(self) -> SentencePieceCodec:
        tok = self.model_dir / "tokenizer"
        return SentencePieceCodec(tok / "source.spm", tok / "target.spm")

    def _is_special(self, token: str) -> bool:
        return token in self.special_tokens or (token.startswith(">>") and token.endswith("<<"))

    def _source_affixes(self, source: str, target: str) -> tuple[list[str], list[str]]:
        if self._lang_tokens:
            return [self._lang_tokens[target]], ["</s>"]
        return [], ["</s>"]
