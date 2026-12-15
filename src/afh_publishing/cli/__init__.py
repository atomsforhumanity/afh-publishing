"""afh-publish: publish Atoms for Humanity research.

  afh-publish finding <command>   findings at findings.afh.org (new, check, preview, publish, ...)
  afh-publish si <command>        supporting information at publications.afh.org
  afh-publish post <command>      a Stacks post's sources: check before a push, tag after a release

`afh-findings` (the old name) still works, with the findings commands at the top level."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from afh_publishing import TOOL
from afh_publishing.cli import findings, post, si
from afh_publishing.errors import PublishingError


def parser() -> argparse.ArgumentParser:
    name = Path(sys.argv[0]).name
    p = argparse.ArgumentParser(
        prog=name if name in ("afh-publish", "afh-findings") else "afh-publish",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("--version", action="version", version=TOOL)
    p.add_argument("--config", help="settings file (default ~/.config/afh-publishing/config.toml)")
    p.add_argument("--store", help="'r2' (default) or 'file:/path' to publish into a local folder")
    # --config and --store also work after the group word: `finding --store X list`.
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument("--config", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    shared.add_argument("--store", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="command", metavar="{finding,si,post}", required=True)
    group = sub.add_parser(
        "finding", aliases=["findings"], help="findings at findings.afh.org", parents=[shared]
    )
    findings.register(group.add_subparsers(dest="finding_command", required=True))
    si.register(sub, parents=[shared])
    post.register(sub, parents=[shared])
    findings.register(sub, hidden=True)  # the old spelling: `afh-findings publish ...`
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        return int(args.func(args))
    except (ValueError, PublishingError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print(
            "Interrupted. Nothing half-done is visible; run the same command again.",
            file=sys.stderr,
        )
        return 130
    except Exception as exc:
        # Storage and network failures: the service's own message, not a traceback.
        if type(exc).__module__.split(".")[0] in ("botocore", "boto3", "s3transfer", "urllib3"):
            print(f"storage error: {exc}", file=sys.stderr)
            return 1
        raise
