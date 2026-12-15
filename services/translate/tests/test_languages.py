from __future__ import annotations

import pytest

from xy_translate import languages as L


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("en", "en"),
        ("EN", "en"),
        ("eng", "en"),
        ("fra", "fr"),
        ("fre", "fr"),
        ("deu", "de"),
        ("ast", "ast"),
        ("ceb", "ceb"),
        ("ilo", "ilo"),
        ("zh", "zh"),
        ("zh-Hans", "zh"),
        ("zh_hant", "zh-Hant"),
        ("zho_Hant", "zh-Hant"),
        ("cmn_Hans", "zh"),
        ("cmn", "zh"),
        ("yue_Hant", "yue"),
        ("yue_Hans", "yue-Hans"),
        ("pt_br", "pt-BR"),
        ("pt-BR", "pt-BR"),
        ("srp_Latn", "sr-Latn"),
        ("srp_Cyrl", "sr"),
        ("arb_Arab", "ar"),
        ("zsm_Latn", "ms"),
        ("iw", "he"),
        ("ROMANCE", "romance"),
        ("nso", "nso"),
    ],
)
def test_canonical(code: str, expected: str) -> None:
    assert L.canonical(code) == expected


@pytest.mark.parametrize("bad", ["", " ", "e", "en us", "en--us", "123", "x" * 40, "en/../x"])
def test_canonical_rejects_garbage(bad: str) -> None:
    with pytest.raises(ValueError):
        L.canonical(bad)


def test_iso_table_is_complete() -> None:
    assert len(set(L.ISO639_3_TO_1.values())) == 184  # every ISO 639-1 code
    assert L.ISO639_3_TO_1["nor"] == "no"


def test_m2m100_mapping() -> None:
    m = L.m2m100_token_map()
    assert len(m) == 100
    assert m["nso"] == "__ns__"
    assert "ns" not in m
    assert m["en"] == "__en__"
    assert m["ast"] == "__ast__"
    assert m["zh"] == "__zh__"
    # everything except ns is identity
    assert {k for k, v in m.items() if v != f"__{k}__"} == {"nso"}


def test_nllb_mapping() -> None:
    m = L.nllb_token_map()
    assert len(m) == len(L.NLLB_CODES) == 202  # all canonical codes are unique
    assert m["en"] == "eng_Latn"
    assert m["zh"] == "zho_Hans"
    assert m["zh-Hant"] == "zho_Hant"
    assert m["yue"] == "yue_Hant"
    assert m["ace"] == "ace_Latn"
    assert m["ace-Arab"] == "ace_Arab"
    assert m["ks"] == "kas_Arab"
    assert m["ks-Deva"] == "kas_Deva"
    assert m["kr"] == "knc_Latn"
    assert m["taq-Tfng"] == "taq_Tfng"
    assert m["ar"] == "arb_Arab"
    assert m["ary"] == "ary_Arab"
    assert m["fa"] == "pes_Arab"
    assert m["prs"] == "prs_Arab"
    assert m["ms"] == "zsm_Latn"
    assert m["nso"] == "nso_Latn"
    assert m["sat"] == "sat_Beng"
    assert m["mni"] == "mni_Beng"
    # Script suffix appears only where several NLLB codes share a language.
    with_script = sorted(k for k in m if "-" in k)
    assert with_script == ["ace-Arab", "bjn-Arab", "kr-Arab", "ks-Deva", "taq-Tfng", "zh-Hant"]


def test_nllb_and_m2m100_share_codes() -> None:
    shared = set(L.m2m100_token_map()) & set(L.nllb_token_map())
    assert {"en", "de", "fr", "zh", "ja", "nso", "ast", "ceb", "ilo", "ff", "ms", "fa"} <= shared


def test_marian_tokens() -> None:
    assert L.marian_token_to_canonical(">>fra<<") == "fr"
    assert L.marian_token_to_canonical(">>fr<<") == "fr"
    assert L.marian_token_to_canonical(">>pt_BR<<") == "pt-BR"
    assert L.marian_token_to_canonical(">>cmn_Hant<<") == "zh-Hant"
    assert L.marian_token_to_canonical("hello") is None


def test_marian_token_map_prefers_explicit_default_script() -> None:
    tokens = [">>cmn<<", ">>cmn_Hans<<", ">>cmn_Hant<<", ">>yue<<", ">>yue_Hant<<", ">>pt_br<<", ">>pt_BR<<", ">>fra<<"]
    m = L.marian_token_map(tokens)
    assert m == {
        "zh": ">>cmn_Hans<<",
        "zh-Hant": ">>cmn_Hant<<",
        "yue": ">>yue_Hant<<",
        "pt-BR": ">>pt_br<<",
        "fr": ">>fra<<",
    }


@pytest.mark.parametrize(
    ("repo", "expected"),
    [
        ("Helsinki-NLP/opus-mt-en-de", ("en", "de")),
        ("Helsinki-NLP/opus-mt-en-ROMANCE", ("en", "ROMANCE")),
        ("Helsinki-NLP/opus-mt-tc-big-en-ar", ("en", "ar")),
        ("opus-mt-zh-en", ("zh", "en")),
    ],
)
def test_parse_opus_repo(repo: str, expected: tuple[str, str]) -> None:
    assert L.parse_opus_repo(repo) == expected


def test_parse_opus_repo_rejects() -> None:
    with pytest.raises(ValueError):
        L.parse_opus_repo("facebook/m2m100_418M")
    with pytest.raises(ValueError):
        L.parse_opus_repo("Helsinki-NLP/opus-mt-en")


def test_strip_region_and_groups() -> None:
    assert L.strip_region("fr-BE") == "fr"
    assert L.strip_region("sr-Latn") == "sr-Latn"
    assert L.split_language_group("deu_eng_fra") == ["deu", "eng", "fra"]
    assert L.split_language_group("pt_br") == ["pt_br"]
