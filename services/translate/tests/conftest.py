from __future__ import annotations

import json
import threading
from pathlib import Path
from typing import Any, ClassVar

import pytest
from fastapi.testclient import TestClient

from xy_translate.adapters.base import Adapter, LanguageInfo, SegmentTranslation, TranslateOptions
from xy_translate.app import Service, create_app
from xy_translate.config import Settings
from xy_translate.installer import InstallManager, Resolution
from xy_translate.registry import Registry


class StubAdapter(Adapter):
    """Deterministic fake model: 'hello' -> '[de] HELLO'."""

    family: ClassVar[str] = "stub"
    calls: ClassVar[list[dict[str, Any]]] = []
    loads: ClassVar[int] = 0

    @classmethod
    def inspect(cls, model_dir: Path, repo: str) -> LanguageInfo:
        return LanguageInfo(languages=["de", "en", "fr"], pairs=None)

    def load(self) -> None:
        type(self).loads += 1
        self._loaded = True

    def unload(self) -> None:
        self._loaded = False

    def translate(
        self, batch: list[str], source: str, target: str, options: TranslateOptions
    ) -> list[SegmentTranslation]:
        self.check_pair(source, target)
        type(self).calls.append({"batch": list(batch), "source": source, "target": target, "options": options})
        out = []
        for text in batch:
            words = text.split()
            truncated = len(words) > options.max_input_tokens
            words = words[: options.max_input_tokens]
            main = f"[{target}] {' '.join(words).upper()}"
            alts = [f"{main} (alt {k})" for k in range(1, options.num_hypotheses)]
            out.append(
                SegmentTranslation(
                    text=main,
                    alternatives=alts,
                    score=-0.5,
                    truncated=truncated,
                    input_tokens=len(words) + 2,
                    output_tokens=len(words) + 1,
                )
            )
        return out


def write_model(
    models_dir: Path,
    model_id: str,
    *,
    family: str = "stub",
    languages: list[str] | None = None,
    pairs: list[dict[str, str]] | None = None,
    repo: str | None = None,
) -> Path:
    d = models_dir / model_id
    d.mkdir(parents=True, exist_ok=True)
    meta = {
        "id": model_id,
        "repo": repo or f"test/{model_id}",
        "revision": "abc123",
        "family": family,
        "name": model_id,
        "license": "mit",
        "commercial_use": True,
        "quantization": "int8",
        "languages": languages if languages is not None else ["de", "en", "fr"],
        "pairs": pairs,
        "size_bytes": 123,
        "installed_at": "2026-12-15T00:00:00Z",
    }
    (d / "meta.json").write_text(json.dumps(meta))
    return d


@pytest.fixture(autouse=True)
def _reset_stub() -> None:
    StubAdapter.calls = []
    StubAdapter.loads = 0


@pytest.fixture
def models_dir(tmp_path: Path) -> Path:
    d = tmp_path / "models"
    d.mkdir()
    return d


def fake_resolver(licenses: dict[str, str] | None = None):
    licenses = licenses or {}

    def resolve(repo: str, revision: str | None, settings: Settings) -> Resolution:
        from xy_translate.installer import commercial_use_for_license, detect_family, model_id_for_repo

        lic = licenses.get(repo, "mit")
        return Resolution(
            repo=repo,
            model_id=model_id_for_repo(repo),
            revision=revision or "deadbeef",
            family=detect_family(repo, None) or "stub",
            license=lic,
            commercial_use=commercial_use_for_license(lic),
            name=repo.split("/")[-1],
            files=[("config.json", 10), ("pytorch_model.bin", 1000)],
        )

    return resolve


class FakeWorker:
    """Writes a stub model into the tmp dir; can be made to block or fail."""

    def __init__(self) -> None:
        self.gate = threading.Event()
        self.gate.set()
        self.fail: str | None = None
        self.started = threading.Event()

    def __call__(self, job, settings, on_event):
        self.started.set()
        on_event({"event": "progress", "phase": "downloading", "completed": 500, "total": 1010})
        assert self.gate.wait(10)
        if self.fail:
            raise RuntimeError(self.fail)
        on_event({"event": "progress", "phase": "converting", "completed": None, "total": None})
        tmp = settings.models_dir / f".tmp-{job.model_id}-test"
        write_model(settings.models_dir, tmp.name, family="stub", repo=job.repo)
        meta = json.loads((tmp / "meta.json").read_text())
        meta["id"] = job.model_id
        meta["revision"] = job.revision
        (tmp / "meta.json").write_text(json.dumps(meta))
        return {"tmp_dir": str(tmp), "stats": {"download_seconds": 0.1}}


@pytest.fixture
def make_client(models_dir: Path):
    clients: list[TestClient] = []

    def factory(**overrides: Any) -> TestClient:
        worker = overrides.pop("worker", None) or FakeWorker()
        licenses = overrides.pop("licenses", None)
        settings = Settings(models_dir=models_dir, hf_home=models_dir / ".hf-cache", idle_unload_seconds=0, **overrides)
        registry = Registry(settings, adapters={"stub": StubAdapter})
        installs = InstallManager(settings, registry, resolver=fake_resolver(licenses), worker=worker)
        service = Service(settings, registry=registry, installs=installs)
        client = TestClient(create_app(settings, service=service))
        client.__enter__()
        client.worker = worker  # type: ignore[attr-defined]
        client.service = service  # type: ignore[attr-defined]
        clients.append(client)
        return client

    yield factory
    for c in clients:
        c.__exit__(None, None, None)
