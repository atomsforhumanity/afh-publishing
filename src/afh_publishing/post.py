"""A Stacks post's sources, kept in the publications repository (atomsforhumanity/publications):
the checks before a post is pushed or released, and the git tag that records which commit a
released version was built from.

A post's folder holds `publication.yaml` and the MyST that `raven pubs push` sends:

    slug: linus-validation                  # the post's slug on The Stacks
    myst: myst/paper.md                     # default: myst/paper.md
    si: linus-electronic-structure-program  # where its SI is released (default: slug)
    data: [https://publications.afh.org/<data-slug>/si/v1/]   # data releases it uses
    shared: [../linus-electronic-structure-program]  # folders whose code it builds with

`check` finds what went wrong with the first posts: SI links to versions that are only on
staging (or not released at all), changes made in The Stacks' web editor that the next push
would drop, and sources that aren't committed and pushed. `tag` runs after a release: it
confirms that The Stacks has exactly the text here and tags the commit `<slug>/v<N>`.
"""

from __future__ import annotations

import difflib
import json
import re
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from afh_publishing import TOOL
from afh_publishing.errors import PublishingError
from afh_publishing.issues import Issue, error, warning
from afh_publishing.si import SLUG_RE

STACKS_API = "https://api.thestacks.org/api/v1"
SITE = "https://publications.afh.org"
STAGING = "https://publications-staging.afh.org"
SPEC = "publication.yaml"
DIFF_LINES = 40  # lines of a text difference shown

# Links to SI on our site: <host>/<slug>/si/v<N>/<path>, or the old form without "si/".
SI_LINK = re.compile(
    r"https?://(publications(?:-staging)?\.afh\.org)/([a-z0-9][a-z0-9-]*)/(si/)?v(\d+)/"
    r"([^\s)\]\"'<>`]*)"
)
# Drafts that keep changing: never cited from a released post.
DRAFT_LINK = re.compile(r"https?://public\.afh\.org/[^\s)\]\"'<>`]*")
TRAILING = ".,;:!?"
# MyST media directives: raven replaces their local paths with uploaded copies' URLs.
MEDIA = re.compile(r"^(\s*:{3,}\{(?:figure|image|iframe)\})\s+\S+", re.M)


@dataclass(frozen=True)
class Post:
    folder: Path
    slug: str
    myst: Path
    si: str
    data: list[str] = field(default_factory=list)
    shared: list[Path] = field(default_factory=list)  # other folders this post builds from

    @property
    def tag_prefix(self) -> str:
        return f"{self.slug}/v"


class Http:
    """The two requests the checks make; tests replace it."""

    def __init__(self, api: str = STACKS_API) -> None:
        self.api = api.rstrip("/")

    def status(self, url: str) -> int:
        """The status of a HEAD request, after redirects; 0 if the server couldn't be reached."""
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": TOOL})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return int(resp.status)
        except urllib.error.HTTPError as exc:
            return exc.code
        except (urllib.error.URLError, TimeoutError, OSError):
            return 0

    def record(self, slug: str) -> dict[str, Any] | None:
        """The post's record on The Stacks; None until its first release (drafts answer 403)."""
        url = f"{self.api}/publications/p/{urllib.parse.quote(slug)}"
        req = urllib.request.Request(
            url, headers={"User-Agent": TOOL, "Accept": "application/json"}
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.load(resp)
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 404):
                return None
            raise PublishingError(f"The Stacks answered {exc.code} for {slug}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise PublishingError(f"could not reach The Stacks: {exc}") from exc
        rec = data.get("publication", data) if isinstance(data, dict) else None
        if not isinstance(rec, dict) or rec.get("state") != "PUBLISHED":
            return None
        return rec


def load(folder: Path) -> Post:
    """A post's folder, from its publication.yaml."""
    spec_path = folder / SPEC
    if not spec_path.is_file():
        raise PublishingError(f"{folder} has no {SPEC}: is it a post's folder?")
    try:
        spec = yaml.safe_load(spec_path.read_text(encoding="utf-8")) or {}
    except yaml.YAMLError as exc:
        raise PublishingError(f"{spec_path}: {exc}") from exc
    if not isinstance(spec, dict):
        raise PublishingError(f"{spec_path}: expected fields such as slug: and myst:")
    slug = str(spec.get("slug") or "")
    si_slug = str(spec.get("si") or slug)
    for name, value in (("slug", slug), ("si", si_slug)):
        if not SLUG_RE.match(value):
            raise PublishingError(f"{spec_path}: {name}: {value!r} is not a Stacks slug")
    myst = folder / str(spec.get("myst") or "myst/paper.md")
    if not myst.is_file():
        raise PublishingError(f"{spec_path}: myst: {myst} does not exist")
    data = spec.get("data") or []
    if not isinstance(data, list) or not all(isinstance(d, str) for d in data):
        raise PublishingError(f"{spec_path}: data: expected a list of addresses")
    shared = []
    for rel in spec.get("shared") or []:
        path = (folder / str(rel)).resolve()
        if not path.is_dir():
            raise PublishingError(f"{spec_path}: shared: {rel} is not a folder")
        shared.append(path)
    return Post(folder=folder, slug=slug, myst=myst, si=si_slug, data=list(data), shared=shared)


def split(text: str) -> tuple[dict[str, Any], str]:
    """A MyST file's frontmatter and body."""
    m = re.match(r"^---\n(.*?)\n---\n?", text, re.S)
    if not m:
        return {}, text
    meta = yaml.safe_load(m.group(1)) or {}
    return (meta if isinstance(meta, dict) else {}), text[m.end() :]


def normalized(body: str) -> list[str]:
    """A body's lines as The Stacks compares: media paths left out (raven uploads them and
    The Stacks stores its copies' URLs), trailing spaces and blank ends dropped."""
    body = MEDIA.sub(r"\1 <media>", body)
    return [line.rstrip() for line in body.strip().splitlines()]


def _meta_of(rec: dict[str, Any]) -> dict[str, Any]:
    return {
        "title": rec.get("title"),
        "subtitle": rec.get("subtitle"),
        "abstract": rec.get("abstract"),
        "keywords": rec.get("tags") or [],
    }


def differences(meta: dict[str, Any], body: str, rec: dict[str, Any]) -> list[str]:
    """How a MyST file differs from The Stacks' record of a version: field names, then a
    unified diff of the bodies (local lines '-', The Stacks' '+')."""
    out = []
    theirs = _meta_of(rec)
    for name, value in theirs.items():
        mine = meta.get(name)
        if name == "keywords":  # the first is the post's type; the order of the rest is free
            here, there = [str(k) for k in (mine or [])], [str(k) for k in value]
            if here[:1] != there[:1] or sorted(here) != sorted(there):
                out.append(f"keywords: here {mine or []}, on The Stacks {value}")
        elif str(mine or "").strip() != str(value or "").strip():
            out.append(f"{name} differs")
    diff = list(
        difflib.unified_diff(
            normalized(body),
            normalized(str(rec.get("body") or "")),
            "here",
            "The Stacks",
            lineterm="",
            n=1,
        )
    )
    if diff:
        out.append("text differs:")
        out += diff[:DIFF_LINES]
        if len(diff) > DIFF_LINES:
            out.append(f"... {len(diff) - DIFF_LINES} more lines")
    return out


def _git(folder: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(folder), *args], capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        raise PublishingError(f"git {' '.join(args)}: {result.stderr.strip() or 'failed'}")
    return result.stdout


def git_issues(folder: Path) -> list[Issue]:
    """The folder is committed, and the commit is on GitHub."""
    try:
        _git(folder, "rev-parse", "--show-toplevel")
    except PublishingError:
        return [
            error(
                "git", "not in a git repository: keep posts in the publications repo", str(folder)
            )
        ]
    issues = []
    dirty = _git(folder, "status", "--porcelain", "--", ".").splitlines()
    if dirty:
        issues.append(
            error("git", f"{len(dirty)} uncommitted change(s) here: commit them first", str(folder))
        )
    try:
        ahead = int(_git(folder, "rev-list", "--count", "@{upstream}..HEAD").strip())
    except PublishingError:
        issues.append(error("git", "this branch has no upstream: push it first", str(folder)))
    else:
        if ahead:
            issues.append(
                error("git", f"{ahead} commit(s) not pushed: git push first", str(folder))
            )
    return issues


def link_issues(post: Post, body: str, http: Http) -> list[Issue]:
    """Every SI and data address the post links resolves on the live site."""
    issues: list[Issue] = []
    where = str(post.myst)
    for m in sorted({u.rstrip(TRAILING) for u in DRAFT_LINK.findall(body)}):
        issues.append(
            error("links", f"{m} is a draft that keeps changing: link released SI", where)
        )
    seen: set[str] = set()
    for m in SI_LINK.finditer(body):
        host, slug, has_si, version, path = m.groups()
        path = path.rstrip(TRAILING)  # sentence punctuation after a link
        live = f"{SITE}/{slug}/si/v{version}/{path}"
        if host != "publications.afh.org":
            issues.append(error("links", f"links staging: use {live}", where))
            continue
        if not has_si:
            issues.append(warning("links", f"old address form (it redirects): write {live}", where))
        if live in seen:
            continue
        seen.add(live)
        status = http.status(live)
        if status == 200:
            continue
        if status == 0:
            issues.append(warning("links", f"could not reach {live}", where))
        elif http.status(f"{STAGING}/{slug}/si/v{version}/{path}") == 200:
            issues.append(
                error("links", f"{slug} SI v{version} is only on staging: promote it first", live)
            )
        else:
            issues.append(error("links", f"not on the live site ({status})", live))
    for url in post.data:
        status = http.status(url)
        if status != 200:
            issues.append(error("data", f"not on the live site ({status})", url))
    return issues


def released_text(post: Post, version: int) -> str | None:
    """The MyST file as tagged for a released version, or None if that version has no tag."""
    tag = f"{post.tag_prefix}{version}"
    try:
        _git(post.folder, "rev-parse", "--verify", "--quiet", f"refs/tags/{tag}")
        rel = _git(
            post.folder, "ls-files", "--full-name", "--", str(post.myst.relative_to(post.folder))
        ).strip()
        if not rel:
            return None
        return _git(post.folder, "show", f"{tag}:{rel}")
    except PublishingError:
        return None


def stacks_issues(post: Post, text: str, http: Http) -> tuple[list[Issue], list[str]]:
    """Changes on The Stacks since the last release that aren't here: issues, and the
    differences to show."""
    rec = http.record(post.slug)
    if rec is None:
        return [], []
    version = int(rec.get("versionNumber") or 1)
    base = released_text(post, version)
    tag = f"{post.tag_prefix}{version}"
    meta, body = split(base if base is not None else text)
    diff = differences(meta, body, rec)
    if not diff:
        return [], []
    if base is not None:
        msg = (
            f"The Stacks' version {version} differs from tag {tag}: changes made in the web "
            f"editor? Copy them into {post.myst.name} before the next push"
        )
        return [error("stacks", msg, post.slug)], diff
    msg = (
        f"differs from The Stacks' version {version}, and there is no tag {tag} to tell "
        "edits here from edits in the web editor: check that every change on The Stacks "
        "is here before the next push"
    )
    return [warning("stacks", msg, post.slug)], diff


@dataclass
class Report:
    post: Post
    issues: list[Issue]
    differences: list[str]


def check(folder: Path, http: Http | None = None) -> Report:
    """Everything to fix before `raven pubs push` or a release."""
    http = http or Http()
    post = load(folder)
    text = post.myst.read_text(encoding="utf-8")
    issues = git_issues(folder)
    for other in post.shared:  # code this post builds from, kept in another post's folder
        issues += git_issues(other)
    issues += link_issues(post, text, http)
    stacks, diff = stacks_issues(post, text, http)
    return Report(post, issues + stacks, diff)


def tag(
    folder: Path, http: Http | None = None, push: Callable[[Path, str], None] | None = None
) -> str:
    """Tag the commit a released version was built from, after checking that The Stacks
    has exactly this text. Returns the tag."""
    http = http or Http()
    post = load(folder)
    issues = git_issues(folder)
    if issues:
        raise PublishingError("commit and push first", issues)
    rec = http.record(post.slug)
    if rec is None:
        raise PublishingError(f"{post.slug} isn't released on The Stacks yet")
    version = int(rec.get("versionNumber") or 1)
    meta, body = split(post.myst.read_text(encoding="utf-8"))
    diff = differences(meta, body, rec)
    if diff:
        raise PublishingError(
            f"The Stacks' version {version} isn't the text here:\n  " + "\n  ".join(diff)
        )
    name = f"{post.tag_prefix}{version}"
    head = _git(folder, "rev-parse", "HEAD").strip()
    try:
        existing = _git(folder, "rev-parse", "--verify", "--quiet", f"refs/tags/{name}^{{commit}}")
    except PublishingError:
        existing = ""
    if existing.strip() and existing.strip() != head:
        raise PublishingError(f"tag {name} already marks another commit ({existing.strip()[:12]})")
    if not existing.strip():
        doi = rec.get("versionDoi") or ""
        _git(
            folder,
            "tag",
            "-a",
            name,
            "-m",
            f"{post.slug} version {version} on The Stacks {doi}".strip(),
        )
    (push or _push_tag)(folder, name)
    return name


def _push_tag(folder: Path, name: str) -> None:
    _git(folder, "push", "origin", f"refs/tags/{name}")
