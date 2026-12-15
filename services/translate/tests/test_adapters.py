from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

from xy_translate import languages as L
from xy_translate.adapters import M2M100Adapter, MarianAdapter, NLLBAdapter
from xy_translate.adapters.base import TranslateOptions, UnsupportedLanguageError, UnsupportedPairError, check_pair


def _model_dir(tmp_path: Path, vocab: list[str], tokenizer_files: dict[str, str] | None = None) -> Path:
    d = tmp_path / "m"
    (d / "tokenizer").mkdir(parents=True)
    (d / "shared_vocabulary.json").write_text(json.dumps(vocab))
    for name, content in (tokenizer_files or {}).items():
        (d / "tokenizer" / name).write_text(content)
    return d


def test_marian_bilingual(tmp_path: Path) -> None:
    d = _model_dir(
        tmp_path, ["</s>", "<unk>", "▁Hallo"], {"tokenizer_config.json": '{"target_lang": "de", "source_lang": "en"}'}
    )
    info = MarianAdapter.inspect(d, "Helsinki-NLP/opus-mt-en-de")
    assert info.languages == ["de", "en"]
    assert info.pairs == [{"source": "en", "target": "de"}]
    assert info.lang_tokens == {}


def test_marian_three_letter_repo(tmp_path: Path) -> None:
    d = _model_dir(tmp_path, ["</s>", "<unk>"])
    info = MarianAdapter.inspect(d, "Helsinki-NLP/opus-mt-tc-big-eng-fra")
    assert info.pairs == [{"source": "en", "target": "fr"}]


def test_marian_multi_target(tmp_path: Path) -> None:
    vocab = ["</s>", "<unk>", ">>fr<<", ">>es<<", ">>pt_br<<", ">>pt_BR<<", ">>fra<<", "▁x"]
    d = _model_dir(tmp_path, vocab)
    info = MarianAdapter.inspect(d, "Helsinki-NLP/opus-mt-en-ROMANCE")
    assert info.lang_tokens == {"fr": ">>fr<<", "es": ">>es<<", "pt-BR": ">>pt_br<<"}
    assert sorted(p["target"] for p in info.pairs) == ["es", "fr", "pt-BR"]
    assert {p["source"] for p in info.pairs} == {"en"}
    assert info.extra["multi_target"] is True


def test_marian_multi_source_from_tokenizer_config(tmp_path: Path) -> None:
    cfg = json.dumps({"source_lang": "fr+fr_BE+es+es_AR+pt_br+it+la", "target_lang": "en"})
    d = _model_dir(tmp_path, ["</s>"], {"tokenizer_config.json": cfg})
    info = MarianAdapter.inspect(d, "Helsinki-NLP/opus-mt-ROMANCE-en")
    assert [p["source"] for p in info.pairs] == ["fr", "es", "pt", "it", "la"]
    assert {p["target"] for p in info.pairs} == {"en"}


def test_marian_multi_source_from_readme(tmp_path: Path) -> None:
    readme = "### x\n\n* source language(s): deu fra nld\n* target language(s): eng\n"
    d = _model_dir(tmp_path, ["</s>"], {"README.md": readme})
    info = MarianAdapter.inspect(d, "Helsinki-NLP/opus-mt-gmw-en")
    assert [p["source"] for p in info.pairs] == ["de", "fr", "nl"]


def test_marian_group_without_list_keeps_group_name(tmp_path: Path) -> None:
    d = _model_dir(tmp_path, ["</s>"])
    info = MarianAdapter.inspect(d, "Helsinki-NLP/opus-mt-ROMANCE-en")
    assert info.pairs == [{"source": "romance", "target": "en"}]


def test_m2m100_inspect(tmp_path: Path) -> None:
    vocab = ["<s>", "<pad>", "</s>", "<unk>", "▁__", "____"] + [f"__{c}__" for c in L.M2M100_CODES] + ["madeupword0"]
    info = M2M100Adapter.inspect(_model_dir(tmp_path, vocab), "facebook/m2m100_418M")
    assert len(info.languages) == 100 and info.pairs is None
    assert info.lang_tokens["nso"] == "__ns__"


def test_nllb_inspect(tmp_path: Path) -> None:
    vocab = ["<s>", "</s>", "▁eng", *L.NLLB_CODES, "<mask>"]
    info = NLLBAdapter.inspect(_model_dir(tmp_path, vocab), "facebook/nllb-200-distilled-600M")
    assert len(info.languages) == 202
    assert info.lang_tokens["zh-Hant"] == "zho_Hant"


def test_check_pair_messages() -> None:
    with pytest.raises(UnsupportedLanguageError, match="supported languages: de, en"):
        check_pair(["en", "de"], None, "en", "xx")
    with pytest.raises(UnsupportedPairError, match="same"):
        check_pair(["en", "de"], None, "en", "en")
    pairs = [{"source": "en", "target": "de"}, {"source": "de", "target": "fr"}]
    with pytest.raises(UnsupportedPairError, match="en->de, de->fr"):
        check_pair(["en", "de", "fr"], pairs, "en", "fr")
    with pytest.raises(UnsupportedLanguageError, match="source languages: de, en"):
        check_pair(["en", "de", "fr"], pairs, "fr", "de")
    check_pair(["en", "de", "fr"], pairs, "de", "fr")


# --- CT2 adapter logic with a fake translator and codec ----------------------------------


class FakeCodec:
    def encode(self, text: str) -> list[str]:
        return ["▁" + w for w in text.split()]

    def decode(self, pieces: list[str]) -> str:
        return "".join(pieces).replace("▁", " ").strip()


@dataclass
class FakeResult:
    hypotheses: list[list[str]]
    scores: list[float]


class FakeTranslator:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def translate_batch(
        self, source: list[list[str]], target_prefix=None, num_hypotheses=1, **kw: Any
    ) -> list[FakeResult]:
        self.calls.append({"source": source, "target_prefix": target_prefix, "num_hypotheses": num_hypotheses, **kw})
        out = []
        for i, toks in enumerate(source):
            body = [t.upper() for t in toks if not t.startswith("__") and t != "</s>"]
            prefix = list(target_prefix[i]) if target_prefix else []
            hyps = [prefix + body + ["</s>"] + (["▁ALT"] * k) for k in range(num_hypotheses)]
            out.append(FakeResult(hyps, [-0.1 * (k + 1) for k in range(num_hypotheses)]))
        return out


def _m2m_adapter(tmp_path: Path) -> tuple[M2M100Adapter, FakeTranslator]:
    meta = {
        "languages": ["de", "en", "nso"],
        "pairs": None,
        "lang_tokens": {"de": "__de__", "en": "__en__", "nso": "__ns__"},
    }
    a = M2M100Adapter(tmp_path, meta)
    fake = FakeTranslator()
    a._translator, a._codec_obj = fake, FakeCodec()
    return a, fake


def test_m2m100_translate_tokens_prefix_and_order(tmp_path: Path) -> None:
    a, fake = _m2m_adapter(tmp_path)
    batch = ["a b c d e", "x", "hello world"]
    out = a.translate(batch, "en", "nso", TranslateOptions(beam_size=2, max_input_tokens=256, max_batch_size=2))
    assert [o.text for o in out] == ["A B C D E", "X", "HELLO WORLD"]
    # sorted by length and split into batches of 2
    assert [len(c["source"]) for c in fake.calls] == [2, 1]
    first = fake.calls[0]
    assert first["source"][0] == ["__en__", "▁x", "</s>"]
    assert first["target_prefix"] == [["__ns__"], ["__ns__"]]
    assert first["beam_size"] == 2 and first["return_scores"] is True
    assert out[1].input_tokens == 3 and out[1].output_tokens == 2  # "▁X", "</s>" after the prefix
    assert out[0].score == pytest.approx(-0.1)


def test_truncation_keeps_special_tokens(tmp_path: Path) -> None:
    a, fake = _m2m_adapter(tmp_path)
    out = a.translate(["w1 w2 w3 w4 w5 w6 w7 w8 w9 w10", "short"], "en", "de", TranslateOptions(max_input_tokens=8))
    sent = {tuple(s) for c in fake.calls for s in c["source"]}
    assert ("__en__", "▁w1", "▁w2", "▁w3", "▁w4", "▁w5", "▁w6", "</s>") in sent
    assert out[0].truncated is True and out[1].truncated is False
    assert out[0].text == "W1 W2 W3 W4 W5 W6"


def test_num_hypotheses_raises_beam(tmp_path: Path) -> None:
    a, fake = _m2m_adapter(tmp_path)
    out = a.translate(["hi"], "en", "de", TranslateOptions(beam_size=1, num_hypotheses=3))
    assert fake.calls[0]["beam_size"] == 3 and fake.calls[0]["num_hypotheses"] == 3
    assert out[0].text == "HI" and out[0].alternatives == ["HI ALT", "HI ALT ALT"]


def test_default_max_decoding_length(tmp_path: Path) -> None:
    a, fake = _m2m_adapter(tmp_path)
    a.translate(["a b c"], "en", "de", TranslateOptions())
    assert fake.calls[0]["max_decoding_length"] == 2 * 5 + 16 + 1  # 2 * source tokens + 16, +1 for the prefix
    a.translate(["a"], "en", "de", TranslateOptions(max_decoding_length=40))
    assert fake.calls[1]["max_decoding_length"] == 41


def test_marian_multi_target_prepends_token(tmp_path: Path) -> None:
    meta = {
        "languages": ["en", "fr", "pt-BR"],
        "pairs": [{"source": "en", "target": "pt-BR"}, {"source": "en", "target": "fr"}],
        "lang_tokens": {"fr": ">>fr<<", "pt-BR": ">>pt_br<<"},
    }
    a = MarianAdapter(tmp_path, meta)
    fake = FakeTranslator()
    a._translator, a._codec_obj = fake, FakeCodec()
    out = a.translate(["hello"], "en", "pt-BR", TranslateOptions())
    assert fake.calls[0]["source"] == [[">>pt_br<<", "▁hello", "</s>"]]
    assert fake.calls[0]["target_prefix"] is None
    assert out[0].text == "HELLO"  # the >>xx<< token is never decoded into the text


def test_translate_rejects_unsupported(tmp_path: Path) -> None:
    a, _ = _m2m_adapter(tmp_path)
    with pytest.raises(UnsupportedLanguageError):
        a.translate(["x"], "en", "fr", TranslateOptions())


def test_translate_requires_load(tmp_path: Path) -> None:
    a = M2M100Adapter(tmp_path, {"languages": ["en", "de"], "pairs": None, "lang_tokens": {}})
    with pytest.raises(RuntimeError, match="not loaded"):
        a.translate(["x"], "en", "de", TranslateOptions())
