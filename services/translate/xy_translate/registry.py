"""Installed models on disk and the in-memory LRU of loaded models."""

from __future__ import annotations

import gc
import json
import logging
import re
import shutil
import threading
import time
from collections import OrderedDict
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .adapters import ADAPTERS
from .adapters.base import Adapter
from .config import Settings

log = logging.getLogger("xy_translate.registry")

MODEL_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,127}$")
META_FILE = "meta.json"


class ModelNotFoundError(LookupError):
    pass


class ModelBusyError(RuntimeError):
    pass


def iso(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def is_valid_model_id(model_id: str) -> bool:
    return bool(MODEL_ID_RE.match(model_id or "")) and ".." not in model_id


@dataclass
class LoadedModel:
    model_id: str
    adapter: Adapter
    loaded_at: float
    last_used_at: float
    load_ms: float
    in_use: int = 0
    evicted: bool = False


class Registry:
    """Thread-safe view of installed models plus lazily loaded adapters (LRU)."""

    def __init__(self, settings: Settings, adapters: dict[str, type[Adapter]] | None = None):
        self.settings = settings
        self.adapters: dict[str, type[Adapter]] = dict(ADAPTERS if adapters is None else adapters)
        self.models_dir = Path(settings.models_dir)
        self._lock = threading.RLock()
        self._loaded: OrderedDict[str, LoadedModel] = OrderedDict()
        self._load_locks: dict[str, threading.Lock] = {}
        self._last_used: dict[str, float] = {}

    # --- disk ---------------------------------------------------------------------------
    def model_dir(self, model_id: str) -> Path:
        if not is_valid_model_id(model_id):
            raise ModelNotFoundError(model_id)
        return self.models_dir / model_id

    def get_meta(self, model_id: str) -> dict[str, Any] | None:
        """meta.json of an installed model (read from disk every time, it is tiny)."""
        if not is_valid_model_id(model_id):
            return None
        path = self.models_dir / model_id / META_FILE
        try:
            meta = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as exc:
            log.warning("unreadable %s: %s", path, exc)
            return None
        return meta if isinstance(meta, dict) else None

    def installed(self) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        if not self.models_dir.is_dir():
            return out
        for child in sorted(self.models_dir.iterdir()):
            if child.name.startswith(".") or not child.is_dir():
                continue
            meta = self.get_meta(child.name)
            if meta is not None:
                out[child.name] = meta
        return out

    # --- loading ------------------------------------------------------------------------
    def _make_adapter(self, model_id: str, meta: dict[str, Any]) -> Adapter:
        family = meta.get("family")
        cls = self.adapters.get(family or "")
        if cls is None:
            raise RuntimeError(f"model {model_id} has unknown family {family!r}")
        return cls(
            self.models_dir / model_id,
            meta,
            intra_threads=self.settings.intra_threads,
            inter_threads=self.settings.inter_threads,
        )

    def _drop_locked(self, lm: LoadedModel) -> None:
        self._loaded.pop(lm.model_id, None)
        if lm.in_use == 0:
            lm.adapter.unload()
        else:
            lm.evicted = True  # unloaded when the last user releases it
        log.info("unloaded model %s", lm.model_id)

    def _shrink_locked(self, max_count: int) -> None:
        """Unload least recently used idle models until at most max_count are loaded."""
        while len(self._loaded) > max_count:
            victim = next((lm for lm in self._loaded.values() if lm.in_use == 0), None)
            if victim is None:
                break  # everything is busy; temporarily exceed the limit
            self._drop_locked(victim)

    def _evict_for_new_locked(self) -> None:
        self._shrink_locked(self.settings.max_loaded_models - 1)

    def _acquire(self, model_id: str, mark_use: bool) -> tuple[LoadedModel, float]:
        with self._lock:
            lm = self._loaded.get(model_id)
            if lm is not None:
                self._loaded.move_to_end(model_id)
                if mark_use:
                    lm.in_use += 1
                return lm, 0.0
            load_lock = self._load_locks.setdefault(model_id, threading.Lock())
        with load_lock:
            with self._lock:
                lm = self._loaded.get(model_id)
                if lm is not None:  # loaded by another thread while we waited
                    self._loaded.move_to_end(model_id)
                    if mark_use:
                        lm.in_use += 1
                    return lm, 0.0
            meta = self.get_meta(model_id)
            if meta is None:
                raise ModelNotFoundError(model_id)
            with self._lock:
                self._evict_for_new_locked()
            gc.collect()
            t0 = time.perf_counter()
            adapter = self._make_adapter(model_id, meta)
            adapter.load()
            load_ms = (time.perf_counter() - t0) * 1000.0
            now = time.time()
            lm = LoadedModel(model_id, adapter, loaded_at=now, last_used_at=now, load_ms=load_ms)
            with self._lock:
                self._evict_for_new_locked()
                self._loaded[model_id] = lm
                if mark_use:
                    lm.in_use += 1
            log.info("loaded model %s in %.0f ms", model_id, load_ms)
            return lm, load_ms

    @contextmanager
    def use(self, model_id: str) -> Iterator[tuple[Adapter, float]]:
        """Lease a loaded adapter (loading it if needed). Yields (adapter, load_ms)."""
        lm, load_ms = self._acquire(model_id, mark_use=True)
        try:
            yield lm.adapter, load_ms
        finally:
            now = time.time()
            with self._lock:
                lm.in_use -= 1
                lm.last_used_at = now
                self._last_used[model_id] = now
                if lm.evicted and lm.in_use == 0:
                    lm.adapter.unload()
                # A load that happened while every model was busy may have exceeded the limit.
                self._shrink_locked(self.settings.max_loaded_models)

    def load(self, model_id: str) -> float:
        _, load_ms = self._acquire(model_id, mark_use=False)
        return load_ms

    def unload(self, model_id: str) -> bool:
        with self._lock:
            lm = self._loaded.get(model_id)
            if lm is None:
                return False
            self._drop_locked(lm)
        gc.collect()
        return True

    def unload_idle(self, idle_seconds: float, now: float | None = None) -> list[str]:
        if idle_seconds <= 0:
            return []
        now = time.time() if now is None else now
        dropped: list[str] = []
        with self._lock:
            for lm in list(self._loaded.values()):
                if lm.in_use == 0 and now - lm.last_used_at > idle_seconds:
                    self._drop_locked(lm)
                    dropped.append(lm.model_id)
        if dropped:
            gc.collect()
        return dropped

    def unload_all_idle(self) -> list[str]:
        """Unload every model that is not serving a request right now."""
        with self._lock:
            victims = [lm for lm in self._loaded.values() if lm.in_use == 0]
            for lm in victims:
                self._drop_locked(lm)
        if victims:
            gc.collect()
        return [lm.model_id for lm in victims]

    def unload_all(self) -> None:
        with self._lock:
            for lm in list(self._loaded.values()):
                self._drop_locked(lm)

    def is_loaded(self, model_id: str) -> bool:
        with self._lock:
            return model_id in self._loaded

    def loaded_info(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {"id": lm.model_id, "loaded_at": iso(lm.loaded_at), "last_used_at": iso(lm.last_used_at)}
                for lm in self._loaded.values()
            ]

    def last_used_at(self, model_id: str) -> float | None:
        with self._lock:
            lm = self._loaded.get(model_id)
            if lm is not None:
                return lm.last_used_at
            return self._last_used.get(model_id)

    # --- removal ------------------------------------------------------------------------
    def delete(self, model_id: str) -> None:
        path = self.model_dir(model_id)
        self.unload(model_id)
        if not path.exists():
            raise ModelNotFoundError(model_id)
        # Rename first so a half-deleted directory never looks installed.
        trash = self.models_dir / f".trash-{model_id}-{int(time.time() * 1000)}"
        path.rename(trash)
        shutil.rmtree(trash, ignore_errors=True)
        with self._lock:
            self._last_used.pop(model_id, None)
