"""NLLB-200 (facebook/nllb-200-*): many-to-many, 202 FLORES-200 codes (``eng_Latn``).

Same token layout as M2M100 (non-legacy NLLB tokenizer behaviour): source
``src_code`` + pieces + ``</s>``, target prefix ``[tgt_code]``. Licensed
CC-BY-NC-4.0: installation is refused unless MT_ALLOW_NON_COMMERCIAL=true.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import ClassVar

from .. import languages as L
from .base import LanguageInfo, read_vocabulary
from .m2m100 import M2M100Adapter

_NLLB_CODE_RE = re.compile(r"^[a-z]{3}_[A-Z][a-z]{3}$")


class NLLBAdapter(M2M100Adapter):
    family: ClassVar[str] = "nllb"

    @classmethod
    def inspect(cls, model_dir: Path, repo: str) -> LanguageInfo:
        vocab = read_vocabulary(model_dir)
        codes = [t for t in vocab if _NLLB_CODE_RE.match(t)]
        if not codes:
            raise ValueError("no xxx_Scrp language tokens found in the model vocabulary")
        token_map = L.nllb_token_map(codes)
        return LanguageInfo(languages=sorted(token_map), pairs=None, lang_tokens=token_map)
