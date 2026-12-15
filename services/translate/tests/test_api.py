from __future__ import annotations

import os
import time

import pytest
from conftest import FakeWorker, StubAdapter, write_model


def _translate(client, **body):
    payload = {"model": "stub-a", "source_lang": "en", "target_lang": "de", "segments": ["hello"]}
    payload.update(body)
    return client.post("/v1/translate", json=payload)


def test_health_and_catalog(make_client) -> None:
    c = make_client()
    assert c.get("/health").json() == {"status": "ok", "version": "0.1.0"}
    data = c.get("/v1/catalog").json()["data"]
    repos = {e["repo"]: e for e in data}
    assert repos["facebook/m2m100_418M"]["commercial_use"] is True
    assert repos["facebook/nllb-200-distilled-600M"]["commercial_use"] is False
    assert repos["Helsinki-NLP/opus-mt-en-de"]["license"] == "cc-by-4.0"
    assert repos["Helsinki-NLP/opus-mt-de-en"]["license"] == "apache-2.0"
    assert len([r for r in repos if "opus-mt" in r]) >= 12
    for e in data:
        assert set(e) == {
            "repo",
            "family",
            "name",
            "description",
            "license",
            "commercial_use",
            "approx_download_mb",
            "languages",
        }


def test_translate_order_length_and_whitespace(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client()
    segs = ["one", "", "  two words ", "   ", "three\n", "four"]
    r = _translate(c, segments=segs)
    assert r.status_code == 200, r.text
    body = r.json()
    texts = [t["text"] for t in body["translations"]]
    assert texts == ["[de] ONE", "", "  [de] TWO WORDS ", "   ", "[de] THREE\n", "[de] FOUR"]
    assert body["translations"][1] == {"text": "", "alternatives": [], "score": None, "truncated": False}
    # empty/whitespace segments never reach the model
    assert StubAdapter.calls[0]["batch"] == ["one", "two words", "three", "four"]
    assert body["model"] == "stub-a" and body["revision"] == "abc123" and body["family"] == "stub"
    assert body["source_lang"] == "en" and body["target_lang"] == "de"
    assert body["usage"] == {"input_tokens": 3 + 4 + 3 + 3, "output_tokens": 2 + 3 + 2 + 2}
    assert set(body["timings"]) == {"load_ms", "translate_ms"}


def test_translate_keeps_line_breaks(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client()
    segs = ["Line one.\nLine two.", "  a\r\n\r\n\tb c  \n", "x\u2028y", "\n \n"]
    r = _translate(c, segments=segs, num_hypotheses=2)
    assert r.status_code == 200, r.text
    ts = r.json()["translations"]
    assert [t["text"] for t in ts] == [
        "[de] LINE ONE.\n[de] LINE TWO.",
        "  [de] A\r\n\r\n\t[de] B C  \n",
        "[de] X\u2028[de] Y",
        "\n \n",
    ]
    assert ts[0]["alternatives"] == ["[de] LINE ONE. (alt 1)\n[de] LINE TWO. (alt 1)"]
    assert ts[3] == {"text": "\n \n", "alternatives": [], "score": None, "truncated": False}
    assert StubAdapter.calls[0]["batch"] == ["Line one.", "Line two.", "a", "b c", "x", "y"]


def test_translate_limits_total_lines(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client(max_segments_per_request=2)
    r = _translate(c, segments=["a\nb\nc\nd", "e\nf\ng\nh"])
    assert r.status_code == 200, r.text
    r = _translate(c, segments=["a\nb\nc\nd\ne"] * 2)
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "TOO_MANY_SEGMENTS"
    assert StubAdapter.loads == 1


def test_translate_all_empty_does_not_load(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client()
    r = _translate(c, segments=["", " "])
    assert r.status_code == 200
    assert [t["text"] for t in r.json()["translations"]] == ["", " "]
    assert StubAdapter.loads == 0


def test_translate_options(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client(beam_size=3, max_input_tokens=64)
    r = _translate(c, segments=["a b"], num_hypotheses=3)
    t = r.json()["translations"][0]
    assert t["text"] == "[de] A B" and t["alternatives"] == ["[de] A B (alt 1)", "[de] A B (alt 2)"]
    opts = StubAdapter.calls[0]["options"]
    assert opts.beam_size == 3 and opts.num_hypotheses == 3 and opts.max_input_tokens == 64
    _translate(c, beam_size=1, max_decoding_length=50)
    opts = StubAdapter.calls[1]["options"]
    assert opts.beam_size == 1 and opts.max_decoding_length == 50


def test_translate_truncated_flag(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client(max_input_tokens=8)
    r = _translate(c, segments=["w " * 20, "short"])
    flags = [t["truncated"] for t in r.json()["translations"]]
    assert flags == [True, False]


def test_language_codes_are_canonicalized(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client()
    r = _translate(c, source_lang="eng", target_lang="DEU")
    assert r.status_code == 200
    assert r.json()["source_lang"] == "en" and r.json()["target_lang"] == "de"


def test_translate_errors(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    write_model(models_dir, "stub-pairs", pairs=[{"source": "en", "target": "de"}])
    c = make_client(max_segments_per_request=3)

    r = _translate(c, model="nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "MODEL_NOT_FOUND"

    r = _translate(c, target_lang="ja")
    assert r.status_code == 400 and r.json()["error"]["code"] == "UNSUPPORTED_LANGUAGE"
    assert "de, en, fr" in r.json()["error"]["message"]

    r = _translate(c, model="stub-pairs", source_lang="de", target_lang="en")
    assert r.status_code == 400 and r.json()["error"]["code"] in ("UNSUPPORTED_PAIR", "UNSUPPORTED_LANGUAGE")
    r = _translate(c, model="stub-pairs", source_lang="en", target_lang="fr")
    assert r.status_code == 400 and r.json()["error"]["code"] == "UNSUPPORTED_LANGUAGE"

    r = _translate(c, source_lang="en", target_lang="en")
    assert r.status_code == 400 and r.json()["error"]["code"] == "UNSUPPORTED_PAIR"

    r = _translate(c, source_lang="not a code")
    assert r.status_code == 400 and r.json()["error"]["code"] == "UNSUPPORTED_LANGUAGE"

    r = _translate(c, segments=["a", "b", "c", "d"])
    assert r.status_code == 413 and r.json()["error"]["code"] == "TOO_MANY_SEGMENTS"

    r = _translate(c, beam_size=9)
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "beam_size" in r.json()["error"]["message"]

    r = c.post("/v1/translate", json={"model": "stub-a"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "VALIDATION_ERROR"

    counters = c.get("/v1/metrics").json()["counters"]
    assert counters["errors"] == counters["requests"] == 9


def test_unknown_route_uses_error_format(make_client) -> None:
    c = make_client()
    r = c.get("/v1/nope")
    assert r.status_code == 404 and r.json()["error"]["code"] == "NOT_FOUND"


def test_auth(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client(api_token="s3cret")
    assert c.get("/health").status_code == 200
    for method, path in [
        ("get", "/v1/models"),
        ("get", "/v1/catalog"),
        ("get", "/v1/metrics"),
        ("post", "/v1/translate"),
        ("post", "/v1/detect"),
        ("post", "/v1/models/install"),
        ("delete", "/v1/models/stub-a"),
    ]:
        r = getattr(c, method)(path)
        assert r.status_code == 401, (method, path)
        assert r.json()["error"]["code"] == "UNAUTHORIZED"
        assert r.headers["www-authenticate"] == "Bearer"
    assert c.get("/v1/models", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert c.get("/v1/models", headers={"Authorization": "Basic s3cret"}).status_code == 401
    assert c.get("/openapi.json").status_code == 404
    ok = {"Authorization": "Bearer s3cret"}
    assert c.get("/v1/models", headers=ok).status_code == 200
    r = c.post(
        "/v1/translate",
        headers=ok,
        json={"model": "stub-a", "source_lang": "en", "target_lang": "fr", "segments": ["x"]},
    )
    assert r.status_code == 200 and r.json()["translations"][0]["text"] == "[fr] X"


def test_auth_off(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client()
    assert c.get("/v1/models").status_code == 200
    assert c.get("/v1/models", headers={"Authorization": "Bearer anything"}).status_code == 200


def test_models_list_get_load_unload_delete(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    write_model(models_dir, "stub-b")
    (models_dir / ".tmp-stub-c-123").mkdir()  # leftover of an interrupted install
    c = make_client(max_loaded_models=1)
    assert not (models_dir / ".tmp-stub-c-123").exists()

    data = c.get("/v1/models").json()["data"]
    assert [m["id"] for m in data] == ["stub-a", "stub-b"]
    m = data[0]
    for key in [
        "id",
        "repo",
        "revision",
        "family",
        "name",
        "license",
        "commercial_use",
        "quantization",
        "languages",
        "pairs",
        "size_bytes",
        "installed_at",
        "status",
        "progress",
        "error",
        "loaded",
        "last_used_at",
    ]:
        assert key in m
    assert m["status"] == "installed" and m["loaded"] is False and m["pairs"] is None

    r = c.post("/v1/models/stub-a/load")
    assert r.status_code == 200 and r.json()["ok"] is True and r.json()["load_ms"] >= 0
    assert c.get("/v1/models/stub-a").json()["loaded"] is True
    # LRU with max 1: loading b unloads a
    c.post("/v1/models/stub-b/load")
    assert c.get("/v1/models/stub-a").json()["loaded"] is False
    assert [x["id"] for x in c.get("/v1/metrics").json()["loaded_models"]] == ["stub-b"]
    _translate(c)  # loads stub-a again, evicting b
    assert c.get("/v1/models/stub-a").json()["last_used_at"] is not None
    assert c.post("/v1/models/stub-a/unload").json()["ok"] is True
    assert c.get("/v1/models/stub-a").json()["loaded"] is False

    assert c.get("/v1/models/missing").status_code == 404
    assert c.post("/v1/models/missing/load").status_code == 404
    assert c.delete("/v1/models/stub-a").json() == {"ok": True}
    assert not (models_dir / "stub-a").exists()
    assert c.get("/v1/models/stub-a").status_code == 404
    assert c.delete("/v1/models/stub-a").status_code == 404


def test_lru_limit_and_idle_unload(make_client, models_dir) -> None:
    for name in ("m1", "m2", "m3"):
        write_model(models_dir, name)
    c = make_client(max_loaded_models=2)
    for name in ("m1", "m2", "m3"):
        assert _translate(c, model=name).status_code == 200
    loaded = [x["id"] for x in c.get("/v1/metrics").json()["loaded_models"]]
    assert loaded == ["m2", "m3"]
    reg = c.service.registry
    assert reg.unload_idle(10, now=time.time() + 5) == []
    assert sorted(reg.unload_idle(10, now=time.time() + 60)) == ["m2", "m3"]


def _wait(cond, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


def test_install_flow(make_client, models_dir) -> None:
    worker = FakeWorker()
    worker.gate.clear()
    c = make_client(worker=worker)
    r = c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-de"})
    assert r.status_code == 202 and r.json() == {"id": "opus-mt-en-de", "status": "installing"}
    assert worker.started.wait(5)
    m = c.get("/v1/models/opus-mt-en-de").json()
    assert m["status"] == "installing" and m["progress"] == {"phase": "downloading", "completed": 500, "total": 1010}
    assert m["revision"] == "deadbeef" and m["license"] == "mit"
    # one install at a time, for any model
    r = c.post("/v1/models/install", json={"repo": "facebook/m2m100_418M"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "INSTALL_IN_PROGRESS"
    assert c.delete("/v1/models/opus-mt-en-de").status_code == 409
    assert _translate(c, model="opus-mt-en-de").status_code == 404
    worker.gate.set()
    assert _wait(lambda: c.get("/v1/models/opus-mt-en-de").json()["status"] == "installed")
    m = c.get("/v1/models/opus-mt-en-de").json()
    assert m["progress"] is None and m["error"] is None
    assert (models_dir / "opus-mt-en-de" / "meta.json").exists()
    assert not list(models_dir.glob(".tmp-*"))
    # already installed -> 409 unless force
    r = c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-de"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "ALREADY_INSTALLED"
    r = c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-de", "force": True, "revision": "v2"})
    assert r.status_code == 202
    assert _wait(lambda: c.service.installs.current is None)
    assert c.get("/v1/models/opus-mt-en-de").json()["revision"] == "v2"


def test_install_failure_and_retry(make_client, models_dir) -> None:
    worker = FakeWorker()
    worker.fail = "disk full"
    c = make_client(worker=worker)
    assert c.post("/v1/models/install", json={"repo": "facebook/m2m100_418M"}).status_code == 202
    assert _wait(lambda: c.get("/v1/models/m2m100_418m").json()["status"] == "failed")
    m = c.get("/v1/models/m2m100_418m").json()
    assert m["error"] == "disk full" and m["progress"] is None
    assert any(x["id"] == "m2m100_418m" for x in c.get("/v1/models").json()["data"])
    assert not (models_dir / "m2m100_418m").exists()
    worker.fail = None
    assert c.post("/v1/models/install", json={"repo": "facebook/m2m100_418M"}).status_code == 202
    assert _wait(lambda: c.get("/v1/models/m2m100_418m").json()["status"] == "installed")
    # a failed job record can also be deleted
    worker.fail = "boom"
    c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-fr"})
    assert _wait(lambda: c.get("/v1/models/opus-mt-en-fr").json()["status"] == "failed")
    assert c.delete("/v1/models/opus-mt-en-fr").json() == {"ok": True}
    assert c.get("/v1/models/opus-mt-en-fr").status_code == 404


@pytest.mark.parametrize(
    ("body", "status", "code"),
    [
        ({"repo": "google/madlad400-3b-mt"}, 400, "NOT_ALLOWLISTED"),
        ({"repo": "facebook/M2M100_418M"}, 400, "NOT_ALLOWLISTED"),
        ({"repo": "not a repo"}, 400, "INVALID_REPO"),
        ({"repo": "facebook/nllb-200-distilled-600M"}, 403, "LICENSE_NOT_ALLOWED"),
        ({}, 422, "VALIDATION_ERROR"),
    ],
)
def test_install_rejections(make_client, body, status, code) -> None:
    c = make_client(licenses={"facebook/nllb-200-distilled-600M": "cc-by-nc-4.0"})
    r = c.post("/v1/models/install", json=body)
    assert r.status_code == status and r.json()["error"]["code"] == code
    assert c.service.installs.current is None  # nothing left reserved
    assert c.get("/v1/models").json()["data"] == []


def test_install_non_commercial_allowed(make_client) -> None:
    c = make_client(allow_non_commercial=True, licenses={"facebook/nllb-200-distilled-600M": "cc-by-nc-4.0"})
    r = c.post("/v1/models/install", json={"repo": "facebook/nllb-200-distilled-600M"})
    assert r.status_code == 202
    assert _wait(lambda: c.get("/v1/models/nllb-200-distilled-600m").json()["status"] == "installed")


def test_detect(make_client) -> None:
    c = make_client()
    texts = [
        "Das ist ein ganz normaler deutscher Satz über das Wetter.",
        "Ceci est une phrase française tout à fait ordinaire.",
        "",
        "   ",
        "This is a perfectly ordinary English sentence.",
        "这是一个普通的中文句子。",
    ]
    r = c.post("/v1/detect", json={"texts": texts})
    assert r.status_code == 200
    res = r.json()["results"]
    assert [x["language"] for x in res] == ["de", "fr", None, None, "en", "zh"]
    assert res[2] == {"language": None, "confidence": 0.0}
    assert all(0.0 <= x["confidence"] <= 1.0 for x in res)
    assert res[0]["confidence"] > 0.9

    # candidates restrict and renormalize
    r = c.post("/v1/detect", json={"texts": ["Das ist gut und schön."], "candidates": ["nl", "de"]})
    x = r.json()["results"][0]
    assert x["language"] == "de" and x["confidence"] > 0.5
    r = c.post("/v1/detect", json={"texts": ["Das ist gut und schön."], "candidates": ["fr", "es"]})
    assert r.json()["results"][0]["language"] in ("fr", "es")
    r = c.post("/v1/detect", json={"texts": ["x"], "candidates": ["qqq"]})
    assert r.status_code == 400 and r.json()["error"]["code"] == "UNSUPPORTED_LANGUAGE"
    r = c.post("/v1/detect", json={"texts": ["x"], "candidates": ["not a code"]})
    assert r.status_code == 422


def test_metrics_shape(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    c = make_client()
    _translate(c, segments=["ab", "cde"])
    m = c.get("/v1/metrics").json()
    assert set(m) == {"process", "cgroup", "loaded_models", "counters"}
    assert set(m["process"]) == {"cpu_percent", "rss_bytes", "threads"}
    assert m["process"]["rss_bytes"] > 0
    assert m["cgroup"] is None or set(m["cgroup"]) == {"memory_limit_bytes", "memory_usage_bytes"}
    assert m["counters"]["requests"] == 1 and m["counters"]["segments"] == 2 and m["counters"]["characters"] == 5
    assert m["loaded_models"][0]["id"] == "stub-a"


def test_busy_model_is_not_evicted_until_released(make_client, models_dir) -> None:
    write_model(models_dir, "m1")
    write_model(models_dir, "m2")
    c = make_client(max_loaded_models=1)
    reg = c.service.registry
    with reg.use("m1") as (a1, _):
        reg.load("m2")  # m1 is busy: both stay loaded for now
        assert [x["id"] for x in reg.loaded_info()] == ["m1", "m2"]
        assert a1._loaded is True
    # releasing m1 brings the count back to the limit (m1 is least recently used)
    assert [x["id"] for x in reg.loaded_info()] == ["m2"]
    assert a1._loaded is False


@pytest.mark.skipif(os.geteuid() == 0, reason="root ignores directory permissions")
def test_read_only_models_dir_still_serves(make_client, models_dir) -> None:
    write_model(models_dir, "stub-a")
    models_dir.chmod(0o555)
    try:
        c = make_client()
        assert _translate(c).status_code == 200
        r = c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-de"})
        assert r.status_code == 500 and r.json()["error"]["code"] == "MODELS_DIR_NOT_WRITABLE"
    finally:
        models_dir.chmod(0o755)


def test_install_unloads_idle_models_when_memory_is_tight(make_client, models_dir, monkeypatch) -> None:
    import xy_translate.installer as inst

    write_model(models_dir, "stub-a")
    c = make_client()
    c.worker.gate.clear()
    monkeypatch.setattr(inst, "cgroup_memory", lambda: {"memory_limit_bytes": 3 * 2**30, "memory_usage_bytes": 0})
    monkeypatch.setattr(inst, "cgroup_anon_bytes", lambda: int(2.5 * 2**30))  # 0.5 GiB free < ~800 MB needed
    r = c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-de"})
    assert r.status_code == 202
    assert c.worker.started.wait(5)
    # loaded while the download runs: still unloaded once conversion starts
    assert c.post("/v1/models/stub-a/load").status_code == 200
    assert c.get("/v1/models/stub-a").json()["loaded"] is True
    c.worker.gate.set()
    assert _wait(lambda: c.service.installs.current is None)
    assert c.get("/v1/models/stub-a").json()["loaded"] is False
    assert c.get("/v1/models/opus-mt-en-de").json()["status"] == "installed"


def test_install_keeps_models_when_memory_is_plenty(make_client, models_dir, monkeypatch) -> None:
    import xy_translate.installer as inst

    write_model(models_dir, "stub-a")
    c = make_client()
    c.post("/v1/models/stub-a/load")
    monkeypatch.setattr(inst, "cgroup_memory", lambda: {"memory_limit_bytes": 16 * 2**30, "memory_usage_bytes": 0})
    monkeypatch.setattr(inst, "cgroup_anon_bytes", lambda: 2**30)
    assert c.post("/v1/models/install", json={"repo": "Helsinki-NLP/opus-mt-en-de"}).status_code == 202
    assert _wait(lambda: c.service.installs.current is None)
    assert c.get("/v1/models/stub-a").json()["loaded"] is True
