from __future__ import annotations

import builtins
import json
from pathlib import Path

import pytest

from xy_translate import comet_score
from xy_translate.metrics import cgroup_memory


def test_comet_missing_prints_hint(tmp_path: Path, monkeypatch, capsys) -> None:
    f = tmp_path / "r.jsonl"
    f.write_text(json.dumps({"src": "a", "mt": "b", "ref": "c"}) + "\n")
    real_import = builtins.__import__

    def fake_import(name, *args, **kwargs):
        if name == "comet" or name.startswith("comet."):
            raise ImportError("No module named 'comet'")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", fake_import)
    assert comet_score.main(["--input", str(f)]) == 2
    assert "pip install unbabel-comet" in capsys.readouterr().err


def test_comet_reads_jsonl(tmp_path: Path) -> None:
    f = tmp_path / "r.jsonl"
    f.write_text(json.dumps({"src": "a", "mt": "b", "ref": "c"}) + "\n\n")
    assert comet_score.read_jsonl(str(f)) == [{"src": "a", "mt": "b", "ref": "c"}]
    f.write_text(json.dumps({"src": "a", "mt": "b"}) + "\n")
    with pytest.raises(ValueError, match="ref"):
        comet_score.read_jsonl(str(f))


def test_cgroup_v2(tmp_path: Path) -> None:
    (tmp_path / "memory.current").write_text("1048576\n")
    (tmp_path / "memory.max").write_text("max\n")
    assert cgroup_memory(tmp_path) == {"memory_limit_bytes": None, "memory_usage_bytes": 1048576}
    (tmp_path / "memory.max").write_text("3221225472\n")
    assert cgroup_memory(tmp_path)["memory_limit_bytes"] == 3221225472


def test_cgroup_v1(tmp_path: Path) -> None:
    v1 = tmp_path / "memory"
    v1.mkdir()
    (v1 / "memory.usage_in_bytes").write_text("2048\n")
    (v1 / "memory.limit_in_bytes").write_text("9223372036854771712\n")
    assert cgroup_memory(tmp_path) == {"memory_limit_bytes": None, "memory_usage_bytes": 2048}


def test_cgroup_absent(tmp_path: Path) -> None:
    assert cgroup_memory(tmp_path) is None


def test_cgroup_anon_bytes(tmp_path: Path) -> None:
    from xy_translate.metrics import cgroup_anon_bytes

    assert cgroup_anon_bytes(tmp_path) is None
    (tmp_path / "memory.stat").write_text("anon 123456\nfile 99\n")
    assert cgroup_anon_bytes(tmp_path) == 123456
