"""FastAPI application: internal MT inference API."""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import logging
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Any, TypeVar

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from . import detect as detect_mod
from . import languages as L
from .adapters.base import TranslateOptions, UnsupportedLanguageError, UnsupportedPairError, check_pair
from .catalog import CATALOG
from .config import Settings, apply_process_env
from .installer import InstallError, InstallManager, cleanup_stale_if_idle
from .metrics import Counters, ProcessMetrics, cgroup_memory
from .registry import ModelNotFoundError, Registry, is_valid_model_id, iso

log = logging.getLogger("xy_translate")
T = TypeVar("T")

MAX_DETECT_TEXTS = 1000


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def error_response(status: int, code: str, message: str) -> JSONResponse:
    headers = {"WWW-Authenticate": "Bearer"} if status == 401 else None
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}}, headers=headers)


# --- request bodies ----------------------------------------------------------------------------


class TranslateRequest(BaseModel):
    model: str = Field(min_length=1, max_length=128)
    source_lang: str = Field(min_length=1, max_length=35)
    target_lang: str = Field(min_length=1, max_length=35)
    segments: list[str]
    beam_size: int | None = Field(default=None, ge=1, le=8)
    num_hypotheses: int | None = Field(default=None, ge=1, le=5)
    max_decoding_length: int | None = Field(default=None, ge=1, le=1024)


class DetectRequest(BaseModel):
    texts: list[str]
    candidates: list[str] | None = None


class InstallRequest(BaseModel):
    repo: str = Field(min_length=1, max_length=200)
    revision: str | None = Field(default=None, max_length=200)
    force: bool = False


# --- app ----------------------------------------------------------------------------------------


class Service:
    """Wires settings, registry, installer and counters together."""

    def __init__(self, settings: Settings, registry: Registry | None = None, installs: InstallManager | None = None):
        self.settings = settings
        self.registry = registry or Registry(settings)
        self.installs = installs or InstallManager(settings, self.registry)
        self.counters = Counters()
        self.process = ProcessMetrics()
        self.semaphore = asyncio.Semaphore(settings.max_concurrent_requests)

    async def run_bounded(self, fn: Callable[[], T]) -> T:
        """Run blocking work in a thread under the concurrency semaphore.

        If the awaiting request is cancelled, the slot stays taken until the thread is
        done, so cancelled requests cannot push concurrency above the limit.
        """
        async with self.semaphore:
            fut = asyncio.get_running_loop().run_in_executor(None, fn)
            try:
                return await asyncio.shield(fut)
            except asyncio.CancelledError:
                with contextlib.suppress(BaseException):
                    await asyncio.wait({fut})
                raise

    # --- model views ------------------------------------------------------------------------
    def model_view(self, model_id: str) -> dict[str, Any] | None:
        meta = self.registry.get_meta(model_id)
        job = self.installs.job(model_id)
        if meta is None and job is None:
            return None
        if meta is not None:
            view: dict[str, Any] = {
                "id": model_id,
                "repo": meta.get("repo"),
                "revision": meta.get("revision"),
                "family": meta.get("family"),
                "name": meta.get("name"),
                "license": meta.get("license"),
                "commercial_use": meta.get("commercial_use"),
                "quantization": meta.get("quantization"),
                "languages": meta.get("languages") or [],
                "pairs": meta.get("pairs"),
                "size_bytes": meta.get("size_bytes"),
                "installed_at": meta.get("installed_at"),
                "status": "installed",
                "progress": None,
                "error": None,
                "loaded": self.registry.is_loaded(model_id),
                "last_used_at": iso(self.registry.last_used_at(model_id)),
                "install_stats": meta.get("install_stats"),
            }
            if job is not None and job.status == "installing":  # reinstall (force) running
                view["status"] = "installing"
                view["progress"] = job.progress
            elif job is not None and job.status == "failed":  # reinstall failed, old files still usable
                view["error"] = job.error
            return view
        assert job is not None
        return {
            "id": job.model_id,
            "repo": job.repo,
            "revision": job.revision,
            "family": job.family,
            "name": job.name or job.repo.split("/")[-1],
            "license": job.license,
            "commercial_use": job.commercial_use,
            "quantization": "int8",
            "languages": [],
            "pairs": None,
            "size_bytes": None,
            "installed_at": None,
            "status": job.status,
            "progress": job.progress if job.status == "installing" else None,
            "error": job.error,
            "loaded": False,
            "last_used_at": None,
            "install_stats": None,
        }

    def list_models(self) -> list[dict[str, Any]]:
        ids = set(self.registry.installed()) | {j.model_id for j in self.installs.jobs()}
        views = (self.model_view(i) for i in sorted(ids))
        return [v for v in views if v is not None]


def create_app(settings: Settings | None = None, service: Service | None = None) -> FastAPI:
    settings = settings or (service.settings if service else Settings.from_env())
    apply_process_env(settings)
    svc = service or Service(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        with contextlib.suppress(OSError):
            settings.models_dir.mkdir(parents=True, exist_ok=True)
        removed = cleanup_stale_if_idle(settings.models_dir)
        if removed:
            log.info("removed leftovers of interrupted installs: %s", removed)
        task = asyncio.create_task(_idle_unloader()) if settings.idle_unload_seconds > 0 else None
        log.info(
            "xy-translate %s ready: models_dir=%s installed=%s auth=%s",
            __version__,
            settings.models_dir,
            sorted(svc.registry.installed()),
            "on" if settings.api_token else "off",
        )
        try:
            yield
        finally:
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
            svc.registry.unload_all()

    async def _idle_unloader() -> None:
        interval = min(60.0, max(1.0, settings.idle_unload_seconds / 10))
        while True:
            await asyncio.sleep(interval)
            try:
                dropped = await asyncio.to_thread(svc.registry.unload_idle, settings.idle_unload_seconds)
                if dropped:
                    log.info("unloaded idle models: %s", dropped)
            except Exception:
                log.exception("idle unloader failed")

    docs = settings.api_token is None  # do not expose an unauthenticated schema when auth is on
    app = FastAPI(
        title="xy-translate",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if docs else None,
    )
    app.state.service = svc

    # --- errors -------------------------------------------------------------------------------
    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: ApiError) -> JSONResponse:
        return error_response(exc.status, exc.code, exc.message)

    @app.exception_handler(InstallError)
    async def _install_error(request: Request, exc: InstallError) -> JSONResponse:
        return error_response(exc.status, exc.code, exc.message)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        if request.url.path == "/v1/translate":
            svc.counters.record_request(0, 0)
            svc.counters.record_error()
        parts = []
        for err in exc.errors():
            loc = ".".join(str(p) for p in err.get("loc", ()) if p != "body")
            parts.append(f"{loc or 'body'}: {err.get('msg')}")
        return error_response(422, "VALIDATION_ERROR", "; ".join(parts) or "invalid request")

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        codes = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}
        return error_response(exc.status_code, codes.get(exc.status_code, f"HTTP_{exc.status_code}"), str(exc.detail))

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        log.exception("unhandled error on %s %s", request.method, request.url.path)
        return error_response(500, "INTERNAL_ERROR", f"{type(exc).__name__}: {exc}")

    # --- auth ---------------------------------------------------------------------------------
    token = settings.api_token

    async def require_token(request: Request) -> None:
        if token is None:
            return
        header = request.headers.get("authorization", "")
        scheme, _, value = header.partition(" ")
        if scheme.lower() != "bearer" or not hmac.compare_digest(value.strip().encode(), token.encode()):
            raise ApiError(401, "UNAUTHORIZED", "missing or invalid bearer token")

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    v1 = APIRouter(prefix="/v1", dependencies=[Depends(require_token)])

    # --- catalog & models ----------------------------------------------------------------------
    @v1.get("/catalog")
    async def catalog() -> dict[str, Any]:
        return {"data": CATALOG}

    @v1.get("/models")
    async def list_models() -> dict[str, Any]:
        return {"data": await asyncio.to_thread(svc.list_models)}

    def _require_installed(model_id: str) -> dict[str, Any]:
        meta = svc.registry.get_meta(model_id) if is_valid_model_id(model_id) else None
        if meta is None:
            job = svc.installs.job(model_id)
            suffix = " (installation in progress)" if job is not None and job.status == "installing" else ""
            raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} is not installed{suffix}")
        return meta

    @v1.get("/models/{model_id}")
    async def get_model(model_id: str) -> dict[str, Any]:
        view = svc.model_view(model_id) if is_valid_model_id(model_id) else None
        if view is None:
            raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} not found")
        return view

    @v1.post("/models/install", status_code=202)
    async def install(req: InstallRequest) -> dict[str, Any]:
        def prepare_and_start() -> str:
            # Runs entirely in a worker thread: once prepared, the job always starts,
            # even if the HTTP client disconnects meanwhile.
            job = svc.installs.prepare(req.repo, req.revision, req.force)
            svc.installs.start(job)
            return job.model_id

        model_id = await asyncio.to_thread(prepare_and_start)
        return {"id": model_id, "status": "installing"}

    @v1.delete("/models/{model_id}")
    async def delete_model(model_id: str) -> dict[str, Any]:
        if not is_valid_model_id(model_id):
            raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} not found")
        job = svc.installs.job(model_id)
        if job is not None and job.status == "installing":
            raise ApiError(409, "INSTALL_IN_PROGRESS", f"model {model_id!r} is being installed")
        if svc.registry.get_meta(model_id) is None:
            if job is not None and svc.installs.forget(model_id):
                return {"ok": True}
            raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} not found")
        try:
            await asyncio.to_thread(svc.registry.delete, model_id)
        except ModelNotFoundError as exc:
            raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} not found") from exc
        if job is not None:
            with contextlib.suppress(InstallError):
                svc.installs.forget(model_id)
        return {"ok": True}

    @v1.post("/models/{model_id}/load")
    async def load_model(model_id: str) -> dict[str, Any]:
        _require_installed(model_id)
        try:
            load_ms = await asyncio.to_thread(svc.registry.load, model_id)
        except ModelNotFoundError as exc:
            raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} is not installed") from exc
        return {"ok": True, "load_ms": round(load_ms, 1)}

    @v1.post("/models/{model_id}/unload")
    async def unload_model(model_id: str) -> dict[str, Any]:
        _require_installed(model_id)
        was_loaded = await asyncio.to_thread(svc.registry.unload, model_id)
        return {"ok": True, "load_ms": 0, "was_loaded": was_loaded}

    # --- translate ------------------------------------------------------------------------------
    @v1.post("/translate")
    async def translate(req: TranslateRequest) -> dict[str, Any]:
        svc.counters.record_request(len(req.segments), sum(len(s) for s in req.segments))
        try:
            return await _translate(req)
        except BaseException:
            svc.counters.record_error()
            raise

    async def _translate(req: TranslateRequest) -> dict[str, Any]:
        segments = req.segments
        if len(segments) > settings.max_segments_per_request:
            raise ApiError(
                413,
                "TOO_MANY_SEGMENTS",
                f"{len(segments)} segments exceed MT_MAX_SEGMENTS_PER_REQUEST={settings.max_segments_per_request}",
            )
        model_id = req.model.strip()
        meta = _require_installed(model_id)
        try:
            source = L.canonical(req.source_lang)
            target = L.canonical(req.target_lang)
        except ValueError as exc:
            raise ApiError(400, "UNSUPPORTED_LANGUAGE", str(exc)) from exc
        try:
            check_pair(meta.get("languages") or [], meta.get("pairs"), source, target)
        except (UnsupportedLanguageError, UnsupportedPairError) as exc:
            raise ApiError(400, exc.code, str(exc)) from exc

        options = TranslateOptions(
            beam_size=req.beam_size or settings.beam_size,
            num_hypotheses=req.num_hypotheses or 1,
            max_decoding_length=req.max_decoding_length,
            max_input_tokens=settings.max_input_tokens,
            max_batch_size=settings.max_batch_size,
        )
        work = [i for i, s in enumerate(segments) if s.strip()]
        cores = [segments[i].strip() for i in work]
        load_ms = translate_ms = 0.0
        results = []
        if work:

            def run() -> tuple[list[Any], float, float]:
                with svc.registry.use(model_id) as (adapter, lms):
                    t0 = time.perf_counter()
                    out = adapter.translate(cores, source, target, options)
                    return out, lms, (time.perf_counter() - t0) * 1000.0

            try:
                results, load_ms, translate_ms = await svc.run_bounded(run)
            except ModelNotFoundError as exc:
                raise ApiError(404, "MODEL_NOT_FOUND", f"model {model_id!r} is not installed") from exc
            except (UnsupportedLanguageError, UnsupportedPairError) as exc:
                raise ApiError(400, exc.code, str(exc)) from exc
            svc.counters.record_translate_ms(translate_ms)

        by_index = dict(zip(work, results, strict=True))
        translations = []
        input_tokens = output_tokens = 0
        for i, seg in enumerate(segments):
            r = by_index.get(i)
            if r is None:
                translations.append({"text": seg, "alternatives": [], "score": None, "truncated": False})
                continue
            stripped_left = seg.lstrip()
            lead = seg[: len(seg) - len(stripped_left)]
            trail = stripped_left[len(stripped_left.rstrip()) :]
            translations.append(
                {
                    "text": lead + r.text + trail,
                    "alternatives": [lead + a + trail for a in r.alternatives],
                    "score": r.score,
                    "truncated": r.truncated,
                }
            )
            input_tokens += r.input_tokens
            output_tokens += r.output_tokens
        return {
            "model": model_id,
            "revision": meta.get("revision"),
            "family": meta.get("family"),
            "source_lang": source,
            "target_lang": target,
            "translations": translations,
            "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens},
            "timings": {"load_ms": round(load_ms, 1), "translate_ms": round(translate_ms, 1)},
        }

    # --- detect & metrics -----------------------------------------------------------------------
    @v1.post("/detect")
    async def detect(req: DetectRequest) -> dict[str, Any]:
        if len(req.texts) > MAX_DETECT_TEXTS:
            raise ApiError(413, "TOO_MANY_SEGMENTS", f"at most {MAX_DETECT_TEXTS} texts per request")
        for c in req.candidates or []:
            if not L.is_valid_tag(c):
                raise ApiError(422, "VALIDATION_ERROR", f"candidates: invalid language code {c!r}")
        try:
            results = await asyncio.to_thread(detect_mod.detect, req.texts, req.candidates)
        except ValueError as exc:
            raise ApiError(400, "UNSUPPORTED_LANGUAGE", str(exc)) from exc
        return {"results": results}

    @v1.get("/metrics")
    async def metrics() -> dict[str, Any]:
        return {
            "process": svc.process.snapshot(),
            "cgroup": cgroup_memory(),
            "loaded_models": svc.registry.loaded_info(),
            "counters": svc.counters.snapshot(),
        }

    app.include_router(v1)
    return app


class _HealthFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "/health" not in record.getMessage()


def main() -> None:
    import uvicorn

    settings = Settings.from_env()
    level = "DEBUG" if settings.log_level == "trace" else settings.log_level.upper()
    logging.basicConfig(level=level, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("uvicorn.access").addFilter(_HealthFilter())
    uvicorn.run(
        create_app(settings),
        host="0.0.0.0",  # container-internal; publish the port only to trusted networks
        port=settings.port,
        log_level=settings.log_level,
        workers=1,
    )


if __name__ == "__main__":
    main()
