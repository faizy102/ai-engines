from __future__ import annotations

from xy_translate.adapters.base import SegmentTranslation
from xy_translate.segments import Slot, assemble, split_segments


def _r(text: str, score: float | None = -1.0, out: int = 1, alts: list[str] | None = None, trunc: bool = False):
    return SegmentTranslation(
        text=text, alternatives=alts or [], score=score, truncated=trunc, input_tokens=1, output_tokens=out
    )


def test_split_keeps_every_character() -> None:
    segs = ["", "  ", "a", " a b ", "a\nb", "a\r\nb\r\n", "\ta  b\x85", "a\v\fb", "\n\n"]
    units, layouts = split_segments(segs)
    for seg, layout in zip(segs, layouts, strict=True):
        rebuilt = "".join(p if isinstance(p, str) else p.lead + units[p.unit] + p.trail for p in layout)
        assert rebuilt == seg
    assert units == ["a", "a b", "a", "b", "a", "b", "a", "b", "a", "b"]


def test_split_layout_shape() -> None:
    units, layouts = split_segments(["  x \r\n y"])
    assert units == ["x", "y"]
    assert layouts == [[Slot(0, "  ", " "), "\r\n", Slot(1, " ", "")]]


def test_assemble_single_line_passes_score_through() -> None:
    _, layouts = split_segments([" hi "])
    t = assemble(" hi ", layouts[0], [_r("HI", score=-0.25)])
    assert t == {"text": " HI ", "alternatives": [], "score": -0.25, "truncated": False}


def test_assemble_multi_line_weights_scores_and_pads_alternatives() -> None:
    seg = "a\nb"
    _, layouts = split_segments([seg])
    results = [_r("A", score=-1.0, out=1, alts=["A1", "A2"]), _r("B", score=-0.5, out=3, alts=["B1"], trunc=True)]
    t = assemble(seg, layouts[0], results)
    assert t["text"] == "A\nB"
    assert t["alternatives"] == ["A1\nB1", "A2\nB"]
    assert t["score"] == (-1.0 * 1 + -0.5 * 3) / 4
    assert t["truncated"] is True


def test_assemble_unknown_score_is_none() -> None:
    _, layouts = split_segments(["a\nb"])
    t = assemble("a\nb", layouts[0], [_r("A", score=None), _r("B")])
    assert t["score"] is None
