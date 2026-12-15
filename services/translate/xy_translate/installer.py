"""Model installation: resolve on the Hub, download, convert to CTranslate2 INT8.

The HTTP API and the CLI share this code. Download and conversion run in a child
process (``python -m xy_translate.installer --spec ...``) so that torch/transformers
memory is returned to the OS when the install ends and an out-of-memory kill only
fails the install, not the service. The child writes the complete model into
``<models>/.tmp-<id>-<rand>``; the parent then renames it into place atomically, so a
crash never leaves a half-installed directory that looks installed.
"""

from __future__ import annotations

import argparse
import contextlib
import fcntl
import fnmatch
import json
import logging
import os
import re
import resource
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import __version__
from .catalog import catalog_entry, commercial_use_for_license
from .config import Settings, apply_process_env
from .metrics import cgroup_anon_bytes, cgroup_memory
from .registry import Registry, is_valid_model_id

log = logging.getLogger("xy_translate.installer")

REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
LOCK_FILE = ".install.lock"
STALE_PREFIXES = (".tmp-", ".old-", ".trash-")

# Small non-weight files copied next to the converted model (tokenizers, configs, card).
AUX_FILES = frozenset(
    {
        "config.json",
        "generation_config.json",
        "tokenizer_config.json",
        "special_tokens_map.json",
        "tokenizer.json",
        "vocab.json",
        "target_vocab.json",
        "added_tokens.json",
        "source.spm",
        "target.spm",
        "sentencepiece.bpe.model",
        "spiece.model",
        "metadata.json",
        "README.md",
    }
)

# --- pure rules (unit tested) --------------------------------------------------------------


class InstallError(Exception):
    """An install request that cannot proceed; carries the HTTP status and error code."""

    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def is_valid_repo(repo: str) -> bool:
    return bool(REPO_RE.match(repo or "")) and ".." not in repo


def model_id_for_repo(repo: str) -> str:
    """``facebook/m2m100_418M`` -> ``m2m100_418m``; ``Helsinki-NLP/opus-mt-en-de`` -> ``opus-mt-en-de``."""
    if not is_valid_repo(repo):
        raise ValueError(f"invalid repository id: {repo!r}")
    model_id = repo.split("/", 1)[1].lower()
    if not is_valid_model_id(model_id):
        raise ValueError(f"cannot derive a model id from {repo!r}")
    return model_id


def is_allowlisted(repo: str, patterns: tuple[str, ...] | list[str]) -> bool:
    """Case-sensitive glob match of the repo id against MT_INSTALL_ALLOWLIST."""
    return any(fnmatch.fnmatchcase(repo, p) for p in patterns)


def detect_family(repo: str, model_type: str | None = None) -> str | None:
    name = repo.split("/")[-1].lower()
    if name.startswith("opus-mt-") or model_type == "marian":
        return "marian"
    if "nllb" in name:
        return "nllb"
    if model_type in ("m2m_100", "m2m100") or name.startswith("m2m100"):
        return "m2m100"
    return None


def select_files(siblings: list[tuple[str, int | None]]) -> list[tuple[str, int | None]]:
    """Choose the files to download: one weight format plus tokenizer/config files."""
    root = {name: size for name, size in siblings if "/" not in name}
    chosen: dict[str, int | None] = {}
    if "model.safetensors" in root:
        chosen["model.safetensors"] = root["model.safetensors"]
    elif "model.safetensors.index.json" in root:
        chosen.update(
            {n: s for n, s in root.items() if n.endswith(".safetensors") or n == "model.safetensors.index.json"}
        )
    elif "pytorch_model.bin" in root:
        chosen["pytorch_model.bin"] = root["pytorch_model.bin"]
    elif "pytorch_model.bin.index.json" in root:
        chosen.update(
            {
                n: s
                for n, s in root.items()
                if re.fullmatch(r"pytorch_model-\d+-of-\d+\.bin", n) or n == "pytorch_model.bin.index.json"
            }
        )
    else:
        raise InstallError(400, "UNSUPPORTED_MODEL", "repository has no PyTorch/safetensors weights")
    chosen.update({n: s for n, s in root.items() if n in AUX_FILES or n.endswith(".spm")})
    if "config.json" not in chosen:
        raise InstallError(400, "UNSUPPORTED_MODEL", "repository has no config.json")
    return sorted(chosen.items())


# --- Hub resolution -------------------------------------------------------------------------


@dataclass
class Resolution:
    repo: str
    model_id: str
    revision: str
    family: str | None
    license: str | None
    commercial_use: bool | None
    name: str
    files: list[tuple[str, int | None]]

    @property
    def total_bytes(self) -> int:
        return sum(s or 0 for _, s in self.files)


def _card_license(info: Any) -> str | None:
    card = getattr(info, "card_data", None)
    lic = getattr(card, "license", None) if card is not None else None
    if isinstance(lic, list):
        lic = lic[0] if lic else None
    if not lic:
        for tag in getattr(info, "tags", None) or []:
            if isinstance(tag, str) and tag.startswith("license:"):
                return tag.split(":", 1)[1]
    return lic if isinstance(lic, str) else None


def resolve_repo(repo: str, revision: str | None, settings: Settings) -> Resolution:
    """Resolve commit sha, license, family and file list via the Hugging Face Hub."""
    apply_process_env(settings)
    from huggingface_hub import HfApi
    from huggingface_hub.errors import GatedRepoError, RepositoryNotFoundError, RevisionNotFoundError

    try:
        info = HfApi(token=settings.hf_token).model_info(repo, revision=revision, files_metadata=True, timeout=30)
    except GatedRepoError as exc:
        raise InstallError(400, "REPO_NOT_ACCESSIBLE", f"{repo} is gated; accept its terms and set HF_TOKEN") from exc
    except RevisionNotFoundError as exc:
        raise InstallError(400, "REVISION_NOT_FOUND", f"revision {revision!r} not found in {repo}") from exc
    except RepositoryNotFoundError as exc:
        raise InstallError(
            400, "REPO_NOT_FOUND", f"{repo} not found on the Hugging Face Hub (private repos need HF_TOKEN)"
        ) from exc
    except Exception as exc:  # network, 5xx, timeouts
        raise InstallError(502, "HUB_UNAVAILABLE", f"could not reach the Hugging Face Hub: {exc}") from exc

    config = getattr(info, "config", None) or {}
    family = detect_family(repo, config.get("model_type") if isinstance(config, dict) else None)
    lic = _card_license(info)
    siblings = [(s.rfilename, getattr(s, "size", None)) for s in (info.siblings or [])]
    entry = catalog_entry(repo)
    return Resolution(
        repo=repo,
        model_id=model_id_for_repo(repo),
        revision=info.sha or (revision or "main"),
        family=family,
        license=lic,
        commercial_use=commercial_use_for_license(lic),
        name=entry["name"] if entry else repo.split("/")[-1],
        files=select_files(siblings),
    )


# Peak memory of the converter child, fitted on measurements (container, arm64):
# opus-mt-en-de (298 MB weights) ~1.16 GB, m2m100_418M (1.94 GB weights) ~2.6 GB.
CONVERT_BASE_BYTES = 800 * 2**20
CONVERT_BYTES_PER_WEIGHT_BYTE = 0.95


def estimate_convert_peak(res: Resolution) -> int:
    weights = sum(size or 0 for name, size in res.files if name.endswith((".bin", ".safetensors")))
    return CONVERT_BASE_BYTES + int(weights * CONVERT_BYTES_PER_WEIGHT_BYTE)


# --- jobs -------------------------------------------------------------------------------------


@dataclass
class InstallJob:
    model_id: str
    repo: str
    force: bool = False
    status: str = "installing"  # installing | installed | failed
    revision: str | None = None
    family: str | None = None
    license: str | None = None
    commercial_use: bool | None = None
    name: str | None = None
    progress: dict[str, Any] | None = None
    error: str | None = None
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    stats: dict[str, Any] = field(default_factory=dict)
    resolution: Resolution | None = None
    previous: InstallJob | None = None
    thread: threading.Thread | None = None

    def set_progress(self, phase: str, completed: int | None = None, total: int | None = None) -> None:
        self.progress = {"phase": phase, "completed": completed, "total": total}

    @property
    def progress_phase(self) -> str | None:
        return (self.progress or {}).get("phase")


ProgressCallback = Callable[[dict[str, Any]], None]
Worker = Callable[[InstallJob, Settings, ProgressCallback], dict[str, Any]]


def _try_lock(models_dir: Path) -> int | None:
    models_dir.mkdir(parents=True, exist_ok=True)
    fd = os.open(models_dir / LOCK_FILE, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return None
    return fd


def _unlock(fd: int | None) -> None:
    if fd is None:
        return
    with contextlib.suppress(OSError):
        fcntl.flock(fd, fcntl.LOCK_UN)
    with contextlib.suppress(OSError):
        os.close(fd)


def cleanup_stale(models_dir: Path) -> list[str]:
    """Remove leftovers of interrupted installs/deletes. Call only while holding the lock."""
    removed: list[str] = []
    if not models_dir.is_dir():
        return removed
    for child in models_dir.iterdir():
        if child.is_dir() and child.name.startswith(STALE_PREFIXES):
            shutil.rmtree(child, ignore_errors=True)
            removed.append(child.name)
    return removed


def cleanup_stale_if_idle(models_dir: Path) -> list[str]:
    try:
        fd = _try_lock(models_dir)
    except OSError as exc:  # e.g. a read-only models volume: serving still works
        log.warning("cannot lock %s (%s); skipping cleanup, installs will fail", models_dir, exc)
        return []
    if fd is None:
        return []
    try:
        return cleanup_stale(models_dir)
    finally:
        _unlock(fd)


class InstallManager:
    """Runs one install at a time (also across processes, via a lock file)."""

    def __init__(
        self,
        settings: Settings,
        registry: Registry,
        resolver: Callable[[str, str | None, Settings], Resolution] = resolve_repo,
        worker: Worker | None = None,
    ):
        self.settings = settings
        self.registry = registry
        self.resolver = resolver
        self.worker: Worker = worker or run_worker_subprocess
        self._lock = threading.Lock()
        self._jobs: dict[str, InstallJob] = {}
        self._current: InstallJob | None = None
        self._lock_fd: int | None = None

    # --- queries ---------------------------------------------------------------------------
    def job(self, model_id: str) -> InstallJob | None:
        with self._lock:
            return self._jobs.get(model_id)

    def jobs(self) -> list[InstallJob]:
        with self._lock:
            return list(self._jobs.values())

    @property
    def current(self) -> InstallJob | None:
        return self._current

    def forget(self, model_id: str) -> bool:
        """Drop a failed job record. Refuses while that model is installing."""
        with self._lock:
            job = self._jobs.get(model_id)
            if job is None:
                return False
            if job.status == "installing":
                raise InstallError(409, "INSTALL_IN_PROGRESS", f"{model_id} is being installed")
            del self._jobs[model_id]
            return True

    # --- install ---------------------------------------------------------------------------
    def prepare(self, repo: str, revision: str | None = None, force: bool = False) -> InstallJob:
        """Validate and resolve an install request; raises InstallError. Blocking (network)."""
        repo = (repo or "").strip()
        if not is_valid_repo(repo):
            raise InstallError(400, "INVALID_REPO", f"invalid repository id {repo!r}; expected 'owner/name'")
        if not is_allowlisted(repo, self.settings.install_allowlist):
            raise InstallError(
                400,
                "NOT_ALLOWLISTED",
                f"{repo} is not in MT_INSTALL_ALLOWLIST ({', '.join(self.settings.install_allowlist) or 'empty'})",
            )
        model_id = model_id_for_repo(repo)
        with self._lock:
            if self._current is not None:
                raise InstallError(
                    409, "INSTALL_IN_PROGRESS", f"another install is running ({self._current.repo}); try again later"
                )
            if self.registry.get_meta(model_id) is not None and not force:
                raise InstallError(
                    409, "ALREADY_INSTALLED", f"{model_id} is already installed; pass force=true to reinstall"
                )
            try:
                fd = _try_lock(self.settings.models_dir)
            except OSError as exc:
                raise InstallError(
                    500, "MODELS_DIR_NOT_WRITABLE", f"cannot write to {self.settings.models_dir}: {exc}"
                ) from exc
            if fd is None:
                raise InstallError(409, "INSTALL_IN_PROGRESS", "another process (CLI?) is installing a model")
            job = InstallJob(model_id=model_id, repo=repo, force=force, previous=self._jobs.get(model_id))
            job.set_progress("resolving")
            self._current = job
            self._jobs[model_id] = job
            self._lock_fd = fd
        try:
            res = self.resolver(repo, revision, self.settings)
            if res.family is None:
                raise InstallError(400, "UNSUPPORTED_MODEL", f"{repo} is not an M2M100, NLLB or OPUS-MT (Marian) model")
            if res.commercial_use is False and not self.settings.allow_non_commercial:
                raise InstallError(
                    403,
                    "LICENSE_NOT_ALLOWED",
                    f"{repo} is licensed {res.license} (non-commercial); set MT_ALLOW_NON_COMMERCIAL=true to allow it",
                )
        except BaseException:
            self._release(job, restore=True)
            raise
        job.resolution = res
        job.revision = res.revision
        job.family = res.family
        job.license = res.license
        job.commercial_use = res.commercial_use
        job.name = res.name
        job.set_progress("downloading", 0, res.total_bytes)
        return job

    def start(self, job: InstallJob, background: bool = True) -> None:
        thread = threading.Thread(target=self._run, args=(job,), name=f"install-{job.model_id}", daemon=True)
        job.thread = thread
        thread.start()
        if not background:
            thread.join()

    def _release(self, job: InstallJob, restore: bool = False) -> None:
        with self._lock:
            if restore:
                if job.previous is not None:
                    self._jobs[job.model_id] = job.previous
                else:
                    self._jobs.pop(job.model_id, None)
            job.previous = None
            if self._current is job:
                self._current = None
            fd, self._lock_fd = self._lock_fd, None
        _unlock(fd)

    def _run(self, job: InstallJob) -> None:
        tmp_dir: Path | None = None
        t0 = time.time()
        try:
            cleanup_stale(self.settings.models_dir)

            def on_event(event: dict[str, Any]) -> None:
                if event.get("event") != "progress":
                    return
                phase = event.get("phase", "?")
                if phase == "converting" and job.progress_phase != "converting":
                    # Checked here, not before the download: models may be loaded while it runs.
                    self._make_room(job)
                job.set_progress(phase, event.get("completed"), event.get("total"))

            result = self.worker(job, self.settings, on_event)
            tmp_dir = Path(result["tmp_dir"])
            job.set_progress("finalizing")
            self._finalize(job.model_id, tmp_dir)
            tmp_dir = None
            self.registry.unload(job.model_id)  # a reinstall must reload the new files
            job.stats.update(result.get("stats") or {})
            job.stats["total_seconds"] = round(time.time() - t0, 1)
            job.status = "installed"
            job.progress = None
            log.info("installed %s (%s) in %.0f s: %s", job.model_id, job.revision, time.time() - t0, job.stats)
        except Exception as exc:
            job.status = "failed"
            job.error = str(exc) or type(exc).__name__
            log.error("install of %s failed: %s", job.repo, job.error)
        finally:
            if tmp_dir is not None:
                shutil.rmtree(tmp_dir, ignore_errors=True)
            job.finished_at = time.time()
            with self._lock:
                if job.status == "installed" and self._jobs.get(job.model_id) is job:
                    del self._jobs[job.model_id]  # meta.json is now the source of truth
            self._release(job)

    def _make_room(self, job: InstallJob) -> None:
        """Unload idle models if the container memory limit cannot fit the converter.

        Without this, converting m2m100_418M (~2.6 GB) next to loaded models in a 3 GB
        container swapped heavily (or would be OOM-killed without swap).
        """
        cg = cgroup_memory()
        anon = cgroup_anon_bytes()
        limit = cg.get("memory_limit_bytes") if cg else None
        if job.resolution is None or not limit or anon is None:
            return
        need = estimate_convert_peak(job.resolution)
        if limit - anon >= need:
            return
        dropped = self.registry.unload_all_idle()
        job.stats["unloaded_for_install"] = dropped
        log.warning(
            "install of %s needs ~%d MB, container has ~%d MB free of %d MB; unloaded idle models %s",
            job.repo,
            need // 2**20,
            (limit - anon) // 2**20,
            limit // 2**20,
            dropped,
        )

    def _finalize(self, model_id: str, tmp_dir: Path) -> None:
        if not (tmp_dir / "meta.json").exists():
            raise RuntimeError("installer produced no meta.json")
        final = self.settings.models_dir / model_id
        if final.exists():
            old = self.settings.models_dir / f".old-{model_id}-{uuid.uuid4().hex[:8]}"
            final.rename(old)
            tmp_dir.rename(final)
            shutil.rmtree(old, ignore_errors=True)
        else:
            tmp_dir.rename(final)


# --- worker (parent side) ------------------------------------------------------------------


def _remove_tmp(tmp_dir: Path) -> None:
    shutil.rmtree(tmp_dir, ignore_errors=True)
    shutil.rmtree(tmp_dir.with_name(tmp_dir.name + "-download"), ignore_errors=True)


def run_worker_subprocess(job: InstallJob, settings: Settings, on_event: ProgressCallback) -> dict[str, Any]:
    """Run download+conversion in a child process and stream its progress events."""
    res = job.resolution
    if res is None:
        raise RuntimeError("install job was not resolved")
    tmp_dir = settings.models_dir / f".tmp-{job.model_id}-{uuid.uuid4().hex[:8]}"
    spec = {
        "repo": res.repo,
        "revision": res.revision,
        "model_id": res.model_id,
        "family": res.family,
        "license": res.license,
        "commercial_use": res.commercial_use,
        "name": res.name,
        "files": [name for name, _ in res.files],
        "total_bytes": res.total_bytes,
        "tmp_dir": str(tmp_dir),
    }
    cmd = [sys.executable, "-m", "xy_translate.installer", "--spec", json.dumps(spec)]
    stderr_tail: deque[str] = deque(maxlen=40)
    result: dict[str, Any] | None = None
    error: str | None = None
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=settings.child_env(), text=True, bufsize=1
    )

    def pump_stderr() -> None:
        assert proc.stderr is not None
        for line in proc.stderr:
            line = line.rstrip()
            if line:
                stderr_tail.append(line)
                log.debug("[installer %s] %s", job.model_id, line)

    t = threading.Thread(target=pump_stderr, daemon=True)
    t.start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            try:
                event = json.loads(line)
            except ValueError:
                continue
            kind = event.get("event")
            if kind == "progress":
                on_event(event)
            elif kind == "done":
                result = event
            elif kind == "error":
                error = event.get("message")
        rc = proc.wait()
    except BaseException:
        proc.kill()
        proc.wait()
        _remove_tmp(tmp_dir)
        raise
    t.join(timeout=5)
    if rc != 0 or result is None:
        _remove_tmp(tmp_dir)
        if error:
            raise RuntimeError(error)
        if rc < 0:
            raise RuntimeError(
                f"installer process was killed by signal {-rc}" + (" (likely out of memory)" if -rc == 9 else "")
            )
        tail = " | ".join(list(stderr_tail)[-5:])
        raise RuntimeError(f"installer process exited with code {rc}: {tail}")
    result["tmp_dir"] = str(tmp_dir)
    return result


# --- worker (child side) -------------------------------------------------------------------


def _peak_rss_bytes() -> int:
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return int(peak if sys.platform == "darwin" else peak * 1024)


def _current_rss_bytes() -> int | None:
    try:
        import psutil

        return int(psutil.Process().memory_info().rss)
    except Exception:
        return None


def _dir_size(path: Path) -> int:
    total = 0
    for p in path.rglob("*"):
        with contextlib.suppress(OSError):
            if p.is_file() and not p.is_symlink():
                total += p.stat().st_size
    return total


def _flush_page_cache(directory: Path) -> None:
    """Write back and drop the page cache of freshly downloaded files.

    Under a container memory limit, gigabytes of dirty page cache from the download plus
    the converter's own memory pushed the converter into swap (8x slower in tests).
    """
    for f in directory.iterdir():
        if not f.is_file():
            continue
        with contextlib.suppress(OSError), open(f, "rb") as fh:
            os.fsync(fh.fileno())
            if hasattr(os, "posix_fadvise"):
                os.posix_fadvise(fh.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)


def install_worker(spec: dict[str, Any], emit: Callable[..., None]) -> dict[str, Any]:
    settings = Settings.from_env()
    apply_process_env(settings)
    repo = spec["repo"]
    total = int(spec.get("total_bytes") or 0) or None
    tmp_dir = Path(spec["tmp_dir"])
    # Download into a private directory next to the output instead of the shared HF cache
    # (huggingface_hub 2.x keeps a cache-wide blob store), so cleanup is a single rmtree.
    download_dir = tmp_dir.with_name(tmp_dir.name + "-download")
    shutil.rmtree(download_dir, ignore_errors=True)

    stop = threading.Event()

    def poll_download() -> None:
        last = -1
        while not stop.wait(1.0):
            size = _dir_size(download_dir) if download_dir.is_dir() else 0
            if size != last:
                last = size
                emit(event="progress", phase="downloading", completed=min(size, total) if total else size, total=total)

    try:
        from huggingface_hub import snapshot_download

        emit(event="progress", phase="downloading", completed=0, total=total)
        poller = threading.Thread(target=poll_download, daemon=True)
        poller.start()
        t0 = time.time()
        try:
            snapshot = Path(
                snapshot_download(
                    repo_id=repo,
                    revision=spec["revision"],
                    allow_patterns=spec["files"],
                    token=settings.hf_token,
                    local_dir=str(download_dir),
                )
            )
        finally:
            stop.set()
            poller.join(timeout=5)
        download_s = time.time() - t0
        download_bytes = sum(f.stat().st_size for f in snapshot.iterdir() if f.is_file())
        _flush_page_cache(snapshot)
        emit(event="progress", phase="downloading", completed=total or download_bytes, total=total or download_bytes)
        rss_after_download = _current_rss_bytes()

        emit(event="progress", phase="converting", completed=None, total=None)
        import ctranslate2
        import transformers
        from ctranslate2.converters import TransformersConverter

        t1 = time.time()
        TransformersConverter(str(snapshot), load_as_float16=True, low_cpu_mem_usage=True).convert(
            str(tmp_dir), quantization="int8"
        )
        convert_s = time.time() - t1
        peak_after_convert = _peak_rss_bytes()

        emit(event="progress", phase="finalizing", completed=None, total=None)
        tok_dir = tmp_dir / "tokenizer"
        tok_dir.mkdir(parents=True, exist_ok=True)
        for f in snapshot.iterdir():
            if f.is_file() and (f.name in AUX_FILES or f.name.endswith(".spm")):
                shutil.copyfile(f, tok_dir / f.name)

        from .adapters import ADAPTERS

        info = ADAPTERS[spec["family"]].inspect(tmp_dir, repo)
        meta = {
            "id": spec["model_id"],
            "repo": repo,
            "revision": spec["revision"],
            "family": spec["family"],
            "name": spec.get("name") or repo.split("/")[-1],
            "license": spec.get("license"),
            "commercial_use": spec.get("commercial_use"),
            "quantization": "int8",
            "languages": info.languages,
            "pairs": info.pairs,
            "lang_tokens": info.lang_tokens,
            "size_bytes": 0,
            "installed_at": datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z"),
            "install_stats": {
                "download_seconds": round(download_s, 1),
                "download_bytes": download_bytes,
                "convert_seconds": round(convert_s, 1),
                "peak_rss_bytes": peak_after_convert,
                "rss_after_download_bytes": rss_after_download,
            },
            "versions": {
                "xy_translate": __version__,
                "ctranslate2": ctranslate2.__version__,
                "transformers": transformers.__version__,
            },
            **info.extra,
        }
        meta["size_bytes"] = _dir_size(tmp_dir)
        tmp_meta = tmp_dir / "meta.json.tmp"
        tmp_meta.write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp_meta.replace(tmp_dir / "meta.json")
        return {"meta": meta, "stats": meta["install_stats"]}
    except BaseException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    finally:
        shutil.rmtree(download_dir, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="xy-translate installer worker (internal)")
    parser.add_argument("--spec", required=True, help="JSON install spec")
    args = parser.parse_args(argv)
    spec = json.loads(args.spec)
    # Keep stdout for protocol messages only; libraries that print go to stderr.
    proto = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    os.dup2(2, 1)
    sys.stdout = sys.stderr
    lock = threading.Lock()

    def emit(**event: Any) -> None:
        with lock:
            proto.write(json.dumps(event) + "\n")
            proto.flush()

    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(name)s: %(message)s")
    try:
        result = install_worker(spec, emit)
    except BaseException as exc:
        emit(event="error", message=f"{type(exc).__name__}: {exc}")
        return 1
    emit(event="done", **result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
