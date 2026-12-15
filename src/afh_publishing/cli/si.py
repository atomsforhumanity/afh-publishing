"""`afh-publish si ...`: supporting information at publications.afh.org."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from afh_publishing import si
from afh_publishing.cli.common import (
    SubParsers,
    confirm,
    load_config,
    print_issues,
    require_publisher,
)
from afh_publishing.errors import PublishingError
from afh_publishing.files import format_bytes

DRY_RUN_LISTED = 200  # files a dry run lists before it summarises (all of them with -v)


def cmd_si_push(args: argparse.Namespace) -> int:
    cfg = load_config(args)
    if not args.dry_run and not require_publisher(cfg):  # before a scan that can take minutes
        return 1
    target = si.target(cfg, args.staging)
    options = si.PushOptions(
        replace=args.replace,
        allow=tuple(args.allow),
        feature=args.feature,
        also_for=tuple(args.also_for),
    )
    try:
        p = si.plan(
            Path(args.dir),
            args.slug,
            args.version,
            target,
            internal_hosts=cfg.internal_hosts,
            options=options,
        )
    except PublishingError as exc:
        print_issues(exc.issues)
        print(f"Not pushed: {exc}", file=sys.stderr)
        return 1
    print_issues(p.warnings + si.warn_unused(p))
    for rel in p.skipped:
        print(f"  skipped (hidden or system file): {rel}")
    print(f"{p.slug} v{p.version}:\n{p.describe()}")
    if args.dry_run:
        shown = p.files if args.verbose else p.files[:DRY_RUN_LISTED]
        for f in shown:
            print(f"  {f.size:>12,}  {f.content_type:<40} {f.path}")
        if len(shown) < len(p.files):
            print(f"  ... and {len(p.files) - len(shown):,} more (-v lists them all)")
        print("Dry run: nothing uploaded.")
        return 0
    if target.site.live and not confirm(
        "A released version can't be changed or taken back. Release it?", args.yes
    ):
        print("Nothing uploaded.")
        return 1
    try:
        si.push(
            p,
            publisher=cfg.publisher,
            resume=args.resume,
            progress=print if args.verbose or len(p.files) > 1000 else lambda _m: None,
            workers=args.workers,
        )
    except PublishingError as exc:
        print(f"Not released: {exc}", file=sys.stderr)
        return 1
    where = p.url if cfg.store == "r2" else f"{target.store.describe()} (not on the site)"
    print(f"Released {p.slug} v{p.version}: {where}")
    if not target.site.live:
        print("  Staging: files may be replaced, and are deleted after 30 days.")
    return 0


def cmd_si_list(args: argparse.Namespace) -> int:
    cfg = load_config(args)
    target = si.target(cfg, args.staging)
    rels = si.releases(target.store, args.slug)
    if args.json:
        print(json.dumps(rels, indent=1, ensure_ascii=False))
        return 0
    for r in rels:
        files = r.get("files") or []
        count = int(r.get("file_count") or len(files))
        size = int(r.get("total_bytes") or sum(int(f["size"]) for f in files))
        print(
            f"{si.si_url(target.site.url, r['slug'], int(r['version']))}  {str(r['released'])[:10]}  "
            f"{count:,} files, {format_bytes(size)}  ({r.get('publisher') or 'unknown'})"
        )
        also = [c["slug"] for c in r.get("covers") or []]
        if also:
            print(f"    also the SI of: {', '.join(also)}")
    if not rels:
        where = f" for {args.slug}" if args.slug else ""
        print(f"Nothing released on the {target.site.name} site{where}")
    return 0


def cmd_si_verify(args: argparse.Namespace) -> int:
    cfg = load_config(args)
    store = si.target(cfg, args.staging).store
    result = si.verify(store, args.slug, args.version, full=args.full)
    for problem in result.problems:
        print(f"  {problem}")
    if result.problems:
        print(f"{len(result.problems)} problem(s)")
        return 1
    if result.hashed == result.files:
        print(f"OK: all {result.files:,} files match their checksums")
    else:
        print(
            f"OK: all {result.files:,} files are there with their recorded sizes; "
            f"{result.hashed:,} checksums checked (--full checks every one)"
        )
    return 0


def cmd_si_promote(args: argparse.Namespace) -> int:
    cfg = load_config(args)
    if not require_publisher(cfg):
        return 1
    live = si.site(cfg, False)
    print(
        f"Copy {args.slug} v{args.version} from staging to {si.si_url(live.url, args.slug, args.version)} "
        "exactly as it is there. A released version can't be changed or taken back."
    )
    if not confirm("Release it?", args.yes):
        print("Nothing copied.")
        return 1
    try:
        doc = si.promote(
            cfg,
            args.slug,
            args.version,
            publisher=cfg.publisher,
            resume=args.resume,
            progress=print,
            workers=args.workers,
        )
    except PublishingError as exc:
        print(f"Not released: {exc}", file=sys.stderr)
        return 1
    where = (
        si.si_url(live.url, args.slug, args.version)
        if cfg.store == "r2"
        else "a local folder (not on the site)"
    )
    print(f"Released {args.slug} v{args.version} ({doc['file_count']:,} files): {where}")
    return 0


def register(sub: SubParsers, parents: list[argparse.ArgumentParser] | None = None) -> None:
    """Add the `si` command group to `sub`."""
    s = sub.add_parser(
        "si",
        help="supporting information for publications on The Stacks (publications.afh.org)",
        parents=parents or [],
    )
    si_sub = s.add_subparsers(dest="si_command", required=True)
    t = si_sub.add_parser(
        "push",
        help="release a folder of static files as <slug>/si/v<N>/ (live: once and for good)",
        description="Release a folder as https://publications.afh.org/<slug>/si/v<N>/. The slug is "
        "the publication's slug on The Stacks and N the Stacks version it goes with. A live "
        "version can't be changed; try it on staging first with --staging.",
    )
    t.add_argument("dir")
    t.add_argument("--slug", required=True, help="the publication's slug on The Stacks")
    t.add_argument(
        "--version", type=int, required=True, help="the Stacks version these files go with"
    )
    t.add_argument(
        "--staging",
        action="store_true",
        help="push to publications-staging.afh.org (replaceable, deleted after 30 days)",
    )
    t.add_argument("--replace", action="store_true", help="staging only: overwrite the version")
    t.add_argument("--dry-run", action="store_true", help="check and list files; upload nothing")
    t.add_argument("--yes", action="store_true", help="release to the live site without a prompt")
    t.add_argument(
        "--allow",
        action="append",
        default=[],
        metavar="TEXT",
        help="a string the privacy scan flagged that is fine to publish (repeatable)",
    )
    t.add_argument(
        "--feature",
        metavar="PAGE",
        help="an HTML page (e.g. figure-tour.html) to show live on the publication's page",
    )
    t.add_argument(
        "--also-for",
        action="append",
        default=[],
        metavar="SLUG[=PAGE]",
        help="another publication this SI serves, and a page it cites (e.g. "
        "result-claisen-chair-boat=s/claisen.html); repeatable",
    )
    t.add_argument("--workers", type=int, default=si.WORKERS, help="parallel uploads")
    t.add_argument("--publisher", help="your name (default: publisher in the config)")
    t.add_argument(
        "--resume", action="store_true", help="live: take over a push that stopped part way"
    )
    t.add_argument(
        "-v",
        "--verbose",
        action="store_true",
        help="list every file in a dry run, and show progress",
    )
    t.set_defaults(func=cmd_si_push)

    t = si_sub.add_parser(
        "promote",
        help="release a checked staging version to the live site (server-side copy)",
    )
    t.add_argument("slug")
    t.add_argument("version", type=int)
    t.add_argument("--yes", action="store_true", help="don't ask for confirmation")
    t.add_argument("--workers", type=int, default=si.WORKERS, help="parallel copies")
    t.add_argument("--publisher", help="your name (default: publisher in the config)")
    t.add_argument("--resume", action="store_true", help="take over a promote that stopped")
    t.set_defaults(func=cmd_si_promote)

    t = si_sub.add_parser("list", help="list released versions")
    t.add_argument("slug", nargs="?")
    t.add_argument("--staging", action="store_true")
    t.add_argument("--json", action="store_true")
    t.set_defaults(func=cmd_si_list)

    t = si_sub.add_parser("verify", help="check a released version against its file list")
    t.add_argument("slug")
    t.add_argument("version", type=int)
    t.add_argument("--staging", action="store_true")
    t.add_argument(
        "--full", action="store_true", help="hash every file, however many and however big"
    )
    t.set_defaults(func=cmd_si_verify)
