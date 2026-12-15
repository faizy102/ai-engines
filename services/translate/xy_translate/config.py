"""Settings from environment variables (all optional)."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

DEFAULT_ALLOWLIST = "facebook/m2m100_418M,facebook/m2m100_1.2B,Helsinki-NLP/opus-mt-*,facebook/nllb-200-*"


def _get(env: Mapping[str, str], name: str) -> str | None:
    value = env.get(name)
    if value is None:
        return None
    value = value.strip()
    return value or None


def _int(env: Mapping[str, str], name: str, default: int, minimum: int, maximum: int | None = None) -> int:
    raw = _get(env, name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer, got {raw!r}") from exc
    if value < minimum or (maximum is not None and value > maximum):
        bounds = f">= {minimum}" if maximum is None else f"between {minimum} and {maximum}"
        raise ValueError(f"{name} must be {bounds}, got {value}")
    return value


def _bool(env: Mapping[str, str], name: str, default: bool) -> bool:
    raw = _get(env, name)
    if raw is None:
        return default
    if raw.lower() in ("1", "true", "yes", "on"):
        return True
    if raw.lower() in ("0", "false", "no", "off"):
        return False
    raise ValueError(f"{name} must be true or false, got {raw!r}")


@dataclass(frozen=True)
class Settings:
    models_dir: Path = Path("/models")
    api_token: str | None = None
    max_loaded_models: int = 2
    idle_unload_seconds: int = 900
    intra_threads: int = 2
    inter_threads: int = 1
    max_batch_size: int = 16
    beam_size: int = 2
    max_input_tokens: int = 256
    max_segments_per_request: int = 64
    max_concurrent_requests: int = 2
    allow_non_commercial: bool = False
    install_allowlist: tuple[str, ...] = tuple(DEFAULT_ALLOWLIST.split(","))
    hf_token: str | None = None
    hf_home: Path = Path("/models/.hf-cache")
    port: int = 8000
    log_level: str = "info"

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        env = os.environ if env is None else env
        models_dir = Path(_get(env, "MT_MODELS_DIR") or "/models")
        allowlist_raw = env.get("MT_INSTALL_ALLOWLIST")
        if allowlist_raw is None:
            allowlist_raw = DEFAULT_ALLOWLIST
        allowlist = tuple(p.strip() for p in allowlist_raw.split(",") if p.strip())
        log_level = (_get(env, "LOG_LEVEL") or "info").lower()
        if log_level not in ("critical", "error", "warning", "info", "debug", "trace"):
            raise ValueError(f"LOG_LEVEL must be one of critical/error/warning/info/debug, got {log_level!r}")
        return cls(
            models_dir=models_dir,
            api_token=_get(env, "MT_API_TOKEN"),
            max_loaded_models=_int(env, "MT_MAX_LOADED_MODELS", 2, 1),
            idle_unload_seconds=_int(env, "MT_IDLE_UNLOAD_SECONDS", 900, 0),
            intra_threads=_int(env, "MT_INTRA_THREADS", 2, 0),
            inter_threads=_int(env, "MT_INTER_THREADS", 1, 1),
            max_batch_size=_int(env, "MT_MAX_BATCH_SIZE", 16, 1),
            beam_size=_int(env, "MT_BEAM_SIZE", 2, 1, 8),
            max_input_tokens=_int(env, "MT_MAX_INPUT_TOKENS", 256, 8, 1024),
            max_segments_per_request=_int(env, "MT_MAX_SEGMENTS_PER_REQUEST", 64, 1),
            max_concurrent_requests=_int(env, "MT_MAX_CONCURRENT_REQUESTS", 2, 1),
            allow_non_commercial=_bool(env, "MT_ALLOW_NON_COMMERCIAL", False),
            install_allowlist=allowlist,
            hf_token=_get(env, "HF_TOKEN"),
            hf_home=Path(_get(env, "HF_HOME") or str(models_dir / ".hf-cache")),
            port=_int(env, "PORT", 8000, 1, 65535),
            log_level=log_level,
        )

    def child_env(self) -> dict[str, str]:
        """Environment for the installer subprocess."""
        env = dict(os.environ)
        env["HF_HOME"] = str(self.hf_home)
        env["MT_MODELS_DIR"] = str(self.models_dir)
        env.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
        env.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
        env.setdefault("TOKENIZERS_PARALLELISM", "false")
        if self.hf_token:
            env["HF_TOKEN"] = self.hf_token
        return env


def apply_process_env(settings: Settings) -> None:
    """Set HF env vars for this process before huggingface_hub is imported."""
    os.environ.setdefault("HF_HOME", str(settings.hf_home))
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    if settings.hf_token:
        os.environ.setdefault("HF_TOKEN", settings.hf_token)
