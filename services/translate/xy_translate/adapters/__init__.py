"""Model family adapters."""

from __future__ import annotations

from .base import Adapter
from .m2m100 import M2M100Adapter
from .marian import MarianAdapter
from .nllb import NLLBAdapter

ADAPTERS: dict[str, type[Adapter]] = {
    M2M100Adapter.family: M2M100Adapter,
    MarianAdapter.family: MarianAdapter,
    NLLBAdapter.family: NLLBAdapter,
}

__all__ = ["ADAPTERS", "Adapter", "M2M100Adapter", "MarianAdapter", "NLLBAdapter"]
