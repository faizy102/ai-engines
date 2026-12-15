"""Score MT output with COMET (offline helper, not part of the service).

    python -m xy_translate.comet_score --input results.jsonl [--model Unbabel/wmt22-comet-da]

Each input line is a JSON object ``{"src": ..., "mt": ..., "ref": ...}``. Prints the
system score and per-segment scores. ``unbabel-comet`` is not installed in the image
(it pulls in a large dependency tree); install it in a separate environment. Note the
model licenses: ``Unbabel/wmt22-comet-da`` is Apache-2.0, CometKiwi models are
non-commercial.
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

INSTALL_HINT = (
    "unbabel-comet is not installed. Install it in a separate virtualenv, e.g.\n"
    "  python -m venv /tmp/comet && /tmp/comet/bin/pip install unbabel-comet\n"
    "then run: /tmp/comet/bin/python -m xy_translate.comet_score --input results.jsonl\n"
    "(run from services/translate so the xy_translate package is importable)."
)


def read_jsonl(path: str) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []
    with open(path, encoding="utf-8") as fh:
        for lineno, line in enumerate(fh, 1):
            line = line.strip()
            if not line:
                continue
            obj = json.loads(line)
            missing = [k for k in ("src", "mt", "ref") if not isinstance(obj.get(k), str)]
            if missing:
                raise ValueError(f"line {lineno}: missing string field(s) {', '.join(missing)}")
            rows.append({"src": obj["src"], "mt": obj["mt"], "ref": obj["ref"]})
    return rows


def score(rows: list[dict[str, str]], model_name: str, batch_size: int, gpus: int) -> Any:
    from comet import download_model, load_from_checkpoint  # lazy: optional dependency

    model = load_from_checkpoint(download_model(model_name))
    return model.predict(rows, batch_size=batch_size, gpus=gpus)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m xy_translate.comet_score", description=__doc__.split("\n\n")[0])
    parser.add_argument("--input", required=True, help="JSONL file with src/mt/ref per line")
    parser.add_argument("--model", default="Unbabel/wmt22-comet-da")
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--gpus", type=int, default=0)
    parser.add_argument("--json", action="store_true", help="print a JSON object instead of text")
    args = parser.parse_args(argv)

    try:
        import comet  # noqa: F401
    except ImportError:
        print(INSTALL_HINT, file=sys.stderr)
        return 2

    rows = read_jsonl(args.input)
    if not rows:
        print("no rows in input", file=sys.stderr)
        return 1
    out = score(rows, args.model, args.batch_size, args.gpus)
    seg_scores = [float(s) for s in out.scores]
    system = float(out.system_score)
    if args.json:
        print(json.dumps({"model": args.model, "system_score": system, "segments": seg_scores}))
    else:
        print(f"model: {args.model}")
        print(f"segments: {len(seg_scores)}")
        print(f"system_score: {system:.4f}")
        for i, s in enumerate(seg_scores, 1):
            print(f"{i}\t{s:.4f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
