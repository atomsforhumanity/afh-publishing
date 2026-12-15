"""`afh-publish post ...`: a Stacks post's sources in the publications repository."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from afh_publishing import post
from afh_publishing.cli.common import SubParsers, print_issues
from afh_publishing.errors import PublishingError
from afh_publishing.issues import has_errors


def cmd_post_check(args: argparse.Namespace) -> int:
    try:
        report = post.check(Path(args.dir), post.Http(args.api))
    except PublishingError as exc:
        print_issues(exc.issues)
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print_issues(report.issues)
    for line in report.differences:
        print(f"    {line}")
    if has_errors(report.issues):
        sys.stdout.flush()
        print(f"{report.post.slug}: fix these before pushing or releasing.", file=sys.stderr)
        return 1
    print(f"{report.post.slug}: ready to push.")
    return 0


def cmd_post_tag(args: argparse.Namespace) -> int:
    try:
        name = post.tag(Path(args.dir), post.Http(args.api))
    except PublishingError as exc:
        print_issues(exc.issues)
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(f"Tagged and pushed {name}.")
    return 0


def register(sub: SubParsers, parents: list[argparse.ArgumentParser] | None = None) -> None:
    """Add the `post` command group to `sub`."""
    s = sub.add_parser(
        "post",
        help="a Stacks post's sources in the publications repository",
        parents=parents or [],
    )
    post_sub = s.add_subparsers(dest="post_command", required=True)
    c = post_sub.add_parser(
        "check",
        help="before `raven pubs push` or a release: SI links, web-editor edits, git",
        description="Check a post's folder (posts/<slug>/ in atomsforhumanity/publications): "
        "every SI and data link points to a version released on publications.afh.org, every "
        "change made in The Stacks' web editor since the last release is in the MyST here, and "
        "the folder is committed and pushed.",
    )
    c.add_argument("dir", help="the post's folder, with its publication.yaml")
    c.add_argument("--api", default=post.STACKS_API, help=argparse.SUPPRESS)
    c.set_defaults(func=cmd_post_check)
    t = post_sub.add_parser(
        "tag",
        help="after a release: tag the commit the released version was built from",
        description="After Colton releases a version on The Stacks: check that The Stacks has "
        "exactly the MyST here, then tag the commit <slug>/v<N> and push the tag.",
    )
    t.add_argument("dir", help="the post's folder, with its publication.yaml")
    t.add_argument("--api", default=post.STACKS_API, help=argparse.SUPPRESS)
    t.set_defaults(func=cmd_post_tag)
