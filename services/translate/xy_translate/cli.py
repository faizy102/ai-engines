"""Operator CLI (same code paths as the HTTP API).

    python -m xy_translate.cli install <repo> [--revision X] [--force]
    python -m xy_translate.cli list
    python -m xy_translate.cli remove <id>

Run it inside the container (``docker exec``) so it uses the same MT_MODELS_DIR. A
running server picks up models installed or removed by the CLI on its next request.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time

from .config import Settings, apply_process_env
from .installer import InstallError, InstallManager
from .registry import ModelNotFoundError, Registry


def _fmt_bytes(n: int | None) -> str:
    if n is None:
        return "?"
    return f"{n / 1e6:.0f} MB"


def cmd_install(settings: Settings, args: argparse.Namespace) -> int:
    registry = Registry(settings)
    manager = InstallManager(settings, registry)
    try:
        job = manager.prepare(args.repo, args.revision, args.force)
    except InstallError as exc:
        print(f"error [{exc.code}]: {exc.message}", file=sys.stderr)
        return 2
    print(
        f"installing {job.repo} as {job.model_id} (revision {job.revision}, license {job.license}, family {job.family})"
    )
    manager.start(job, background=True)
    last = None
    while job.thread is not None and job.thread.is_alive():
        p = job.progress or {}
        line = (
            f"  {p.get('phase')}: {_fmt_bytes(p.get('completed'))} / {_fmt_bytes(p.get('total'))}"
            if p.get("total")
            else f"  {p.get('phase')}"
        )
        if line != last:
            print(line, flush=True)
            last = line
        time.sleep(1.0)
    if job.status != "installed":
        print(f"install failed: {job.error}", file=sys.stderr)
        return 1
    meta = registry.get_meta(job.model_id) or {}
    n_langs = len(meta.get("languages") or [])
    print(f"installed {job.model_id}: {n_langs} languages, size {_fmt_bytes(meta.get('size_bytes'))}")
    print(json.dumps(job.stats, indent=2))
    return 0


def cmd_list(settings: Settings, args: argparse.Namespace) -> int:
    installed = Registry(settings).installed()
    if args.json:
        print(json.dumps(list(installed.values()), indent=2))
        return 0
    if not installed:
        print(f"no models installed in {settings.models_dir}")
        return 0
    for model_id, meta in installed.items():
        langs = meta.get("languages") or []
        pairs = meta.get("pairs")
        scope = "any-to-any" if pairs is None else f"{len(pairs)} pairs"
        print(
            f"{model_id:32} {meta.get('family', '?'):7} {meta.get('license') or '?':14} "
            f"{_fmt_bytes(meta.get('size_bytes')):>8}  {len(langs)} langs, {scope}  "
            f"rev {str(meta.get('revision'))[:10]}"
        )
    return 0


def cmd_remove(settings: Settings, args: argparse.Namespace) -> int:
    try:
        Registry(settings).delete(args.id)
    except ModelNotFoundError:
        print(f"model {args.id!r} not found in {settings.models_dir}", file=sys.stderr)
        return 1
    print(f"removed {args.id}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m xy_translate.cli", description="xy-translate model management")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("install", help="download and convert a Hugging Face model")
    p.add_argument("repo")
    p.add_argument("--revision", default=None)
    p.add_argument("--force", action="store_true", help="reinstall if already installed")
    p = sub.add_parser("list", help="list installed models")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("remove", help="delete an installed model")
    p.add_argument("id")
    args = parser.parse_args(argv)

    settings = Settings.from_env()
    apply_process_env(settings)
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s: %(message)s")
    handlers = {"install": cmd_install, "list": cmd_list, "remove": cmd_remove}
    return handlers[args.command](settings, args)


if __name__ == "__main__":
    sys.exit(main())
