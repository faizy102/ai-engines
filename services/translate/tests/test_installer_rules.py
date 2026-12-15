from __future__ import annotations

import pytest

from xy_translate.config import DEFAULT_ALLOWLIST, Settings
from xy_translate.installer import (
    InstallError,
    commercial_use_for_license,
    detect_family,
    is_allowlisted,
    model_id_for_repo,
    select_files,
)

ALLOW = tuple(DEFAULT_ALLOWLIST.split(","))


@pytest.mark.parametrize(
    ("repo", "model_id"),
    [
        ("facebook/m2m100_418M", "m2m100_418m"),
        ("facebook/m2m100_1.2B", "m2m100_1.2b"),
        ("Helsinki-NLP/opus-mt-en-de", "opus-mt-en-de"),
        ("Helsinki-NLP/opus-mt-en-ROMANCE", "opus-mt-en-romance"),
        ("facebook/nllb-200-distilled-600M", "nllb-200-distilled-600m"),
    ],
)
def test_model_id(repo: str, model_id: str) -> None:
    assert model_id_for_repo(repo) == model_id


@pytest.mark.parametrize("repo", ["", "noslash", "a/b/c", "../etc", "facebook/..", "facebook/ x", "/x"])
def test_model_id_rejects(repo: str) -> None:
    with pytest.raises(ValueError):
        model_id_for_repo(repo)


@pytest.mark.parametrize(
    ("repo", "ok"),
    [
        ("facebook/m2m100_418M", True),
        ("facebook/m2m100_1.2B", True),
        ("Helsinki-NLP/opus-mt-en-de", True),
        ("Helsinki-NLP/opus-mt-tc-big-en-ar", True),
        ("facebook/nllb-200-distilled-600M", True),
        ("facebook/nllb-200-3.3B", True),
        ("facebook/M2M100_418M", False),  # case-sensitive
        ("helsinki-nlp/opus-mt-en-de", False),
        ("facebook/m2m100_418M-evil", False),
        ("someone/opus-mt-en-de", False),
        ("google/madlad400-3b-mt", False),
    ],
)
def test_allowlist(repo: str, ok: bool) -> None:
    assert is_allowlisted(repo, ALLOW) is ok


def test_allowlist_from_env() -> None:
    s = Settings.from_env({"MT_INSTALL_ALLOWLIST": " a/b , c/* "})
    assert s.install_allowlist == ("a/b", "c/*")
    assert is_allowlisted("c/x", s.install_allowlist)
    assert not is_allowlisted("a/bb", s.install_allowlist)
    assert Settings.from_env({"MT_INSTALL_ALLOWLIST": ""}).install_allowlist == ()


@pytest.mark.parametrize(
    ("lic", "expected"),
    [
        ("mit", True),
        ("MIT", True),
        ("apache-2.0", True),
        ("cc-by-4.0", True),
        ("cc0-1.0", True),
        ("bsd-3-clause", True),
        ("bsd", True),
        ("cc-by-nc-4.0", False),
        ("cc-by-nc-sa-4.0", False),
        ("cc-by-nc-nd-4.0", False),
        ("fair-noncommercial-research-license", False),
        ("cc-by-sa-4.0", None),
        ("gpl-3.0", None),
        ("other", None),
        ("ncsa", None),
        (None, None),
        ("", None),
    ],
)
def test_commercial_use(lic: str | None, expected: bool | None) -> None:
    assert commercial_use_for_license(lic) is expected


def test_detect_family() -> None:
    assert detect_family("facebook/m2m100_418M", "m2m_100") == "m2m100"
    assert detect_family("facebook/nllb-200-distilled-600M", "m2m_100") == "nllb"
    assert detect_family("Helsinki-NLP/opus-mt-en-de", "marian") == "marian"
    assert detect_family("Helsinki-NLP/opus-mt-en-de", None) == "marian"
    assert detect_family("google/t5-small", "t5") is None


def test_select_files_prefers_safetensors_and_skips_other_frameworks() -> None:
    siblings = [
        (".gitattributes", 1),
        ("README.md", 10),
        ("config.json", 5),
        ("pytorch_model.bin", 1000),
        ("model.safetensors", 900),
        ("tf_model.h5", 1000),
        ("rust_model.ot", 1000),
        ("flax_model.msgpack", 1000),
        ("source.spm", 7),
        ("target.spm", 8),
        ("vocab.json", 9),
        ("tokenizer_config.json", 3),
        ("onnx/model.onnx", 5),
    ]
    names = [n for n, _ in select_files(siblings)]
    assert names == sorted(
        [
            "README.md",
            "config.json",
            "model.safetensors",
            "source.spm",
            "target.spm",
            "tokenizer_config.json",
            "vocab.json",
        ]
    )


def test_select_files_m2m100_layout() -> None:
    siblings = [
        ("config.json", 1),
        ("generation_config.json", 1),
        ("pytorch_model.bin", 1935796948),
        ("rust_model.ot", 1),
        ("sentencepiece.bpe.model", 2),
        ("special_tokens_map.json", 1),
        ("tokenizer_config.json", 1),
        ("vocab.json", 3),
    ]
    names = [n for n, _ in select_files(siblings)]
    assert "pytorch_model.bin" in names and "sentencepiece.bpe.model" in names and "rust_model.ot" not in names


def test_select_files_requires_weights() -> None:
    with pytest.raises(InstallError) as exc:
        select_files([("config.json", 1), ("tf_model.h5", 1)])
    assert exc.value.code == "UNSUPPORTED_MODEL"


def test_settings_validation() -> None:
    with pytest.raises(ValueError):
        Settings.from_env({"MT_BEAM_SIZE": "0"})
    with pytest.raises(ValueError):
        Settings.from_env({"MT_ALLOW_NON_COMMERCIAL": "maybe"})
    s = Settings.from_env({"MT_MODELS_DIR": "/data/m", "MT_ALLOW_NON_COMMERCIAL": "true"})
    assert str(s.hf_home) == "/data/m/.hf-cache"
    assert s.allow_non_commercial is True
