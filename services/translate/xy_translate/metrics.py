"""Process, cgroup and request metrics."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

import psutil

_UNLIMITED = 1 << 60


class Counters:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.requests = 0
        self.segments = 0
        self.characters = 0
        self.errors = 0
        self.translate_ms_total = 0.0

    def record_request(self, segments: int, characters: int) -> None:
        with self._lock:
            self.requests += 1
            self.segments += segments
            self.characters += characters

    def record_error(self) -> None:
        with self._lock:
            self.errors += 1

    def record_translate_ms(self, ms: float) -> None:
        with self._lock:
            self.translate_ms_total += ms

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "requests": self.requests,
                "segments": self.segments,
                "characters": self.characters,
                "errors": self.errors,
                "translate_ms_total": round(self.translate_ms_total, 1),
            }


def _read_int(path: Path) -> int | None:
    try:
        raw = path.read_text().strip()
    except OSError:
        return None
    if raw == "max":
        return None
    try:
        value = int(raw)
    except ValueError:
        return None
    return None if value >= _UNLIMITED else value


def cgroup_memory(root: Path = Path("/sys/fs/cgroup")) -> dict[str, int | None] | None:
    """Memory limit/usage of this container from cgroup v2, else v1; None if absent."""
    v2_current = root / "memory.current"
    if v2_current.exists():
        return {
            "memory_limit_bytes": _read_int(root / "memory.max"),
            "memory_usage_bytes": _read_int(v2_current),
        }
    v1 = root / "memory"
    if (v1 / "memory.usage_in_bytes").exists():
        return {
            "memory_limit_bytes": _read_int(v1 / "memory.limit_in_bytes"),
            "memory_usage_bytes": _read_int(v1 / "memory.usage_in_bytes"),
        }
    return None


def cgroup_anon_bytes(root: Path = Path("/sys/fs/cgroup")) -> int | None:
    """Anonymous (non-reclaimable without swap) memory of this cgroup, if known."""
    for path, key in ((root / "memory.stat", "anon"), (root / "memory" / "memory.stat", "total_rss")):
        try:
            lines = path.read_text().splitlines()
        except OSError:
            continue
        for line in lines:
            name, _, value = line.partition(" ")
            if name == key and value.strip().isdigit():
                return int(value)
    return None


class ProcessMetrics:
    def __init__(self) -> None:
        self._proc = psutil.Process()
        self._proc.cpu_percent(interval=None)  # prime: the first call always returns 0

    def snapshot(self) -> dict[str, Any]:
        with self._proc.oneshot():
            return {
                "cpu_percent": self._proc.cpu_percent(interval=None),
                "rss_bytes": self._proc.memory_info().rss,
                "threads": self._proc.num_threads(),
            }
