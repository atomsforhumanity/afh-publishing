"""Supporting information (SI) for publications.afh.org: one folder of static files per
version of a publication on The Stacks, written once and never changed.

Bucket layout (live: afh-publications; staging: afh-publications-staging):

    <slug>/v<N>/<path>           the version's files; <slug> is the publication's slug on
                                 The Stacks, and N the Stacks version it goes with
    <slug>/v<N>/_files.jsonl.gz  the file list with checksums, for versions of more than
                                 2,000 files (smaller versions list their files inline)
    <slug>/v<N>/_claim.json      live site only, while a push or promote runs: written first,
                                 with If-None-Match, so two runs can't write one version
    <slug>/v<N>/_release.json    written last, with If-None-Match. The site serves a version
                                 only once this exists, so an interrupted push is never visible
                                 and can be finished with --resume.

One SI can serve several publications (a series of posts from one manuscript): it is
released under one slug, and `covers` names the other publications and the pages each one
cites, so their pages on the site link to it.

A qcstore export (`qcstore export`: a folder with qcstore's manifest.json) can be part of a
version, e.g. a dataset's records under store/. Readers open it by URL with
Store("https://.../store/"), which needs the export as written: its `.listing` file in every
folder and its file names with %XX escapes, which other folders may not contain.

On the live site a released version can't be replaced. On staging, --replace overwrites the
version, and the bucket deletes everything after 30 days. `promote` copies a checked staging
version to the live site, server-side, so what goes live is exactly what was checked.
"""

from __future__ import annotations

import collections
import gzip
import json
import os
import re
import uuid
from collections.abc import Callable, Iterable
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from afh_publishing import TOOL, privacy
from afh_publishing.clock import now
from afh_publishing.config import Config
from afh_publishing.errors import PublishingError
from afh_publishing.files import FileEntry, format_bytes, is_html
from afh_publishing.issues import Issue, error, has_errors, warning
from afh_publishing.store import PreconditionFailed, Store, open_bucket

RELEASE = "_release.json"
FILES_LIST = "_files.jsonl.gz"
CLAIM = "_claim.json"
TOOL_FILES = (RELEASE, FILES_LIST, CLAIM)  # names a release folder reserves for the tool
INLINE_FILES_MAX = 2000  # more files than this go in FILES_LIST instead of _release.json
PARALLEL_SCAN_MIN = 2000  # scan in parallel processes from this many files
PAGES_MAX = 300
WORKERS = 32
HASH_LIMIT = 512 * 1024**2  # `verify` hashes files up to this size; bigger ones by size only
SCHEMA = "afh-publications-release/1"
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SKIPPED_NAMES = {"__pycache__", "Thumbs.db", "desktop.ini"}
BAD_NAME_CHARS = '\\?#%"<>'  # break links written by hand
QCSTORE_MANIFEST = "manifest.json"
QCSTORE_LISTING = ".listing"  # a qcstore export's file list, one per folder
JSON_TYPE = "application/json; charset=utf-8"


def si_url(site_url: str, slug: str, version: int) -> str:
    """The public address of SI version `version` of `slug`: <site>/<slug>/si/v<N>/.

    The bucket keeps each version under <slug>/v<N>/; the old addresses of that form
    redirect to this one."""
    return f"{site_url}/{slug}/si/v{version}/"


@dataclass(frozen=True)
class Site:
    name: str  # "live" or "staging"
    bucket: str
    url: str

    @property
    def live(self) -> bool:
        return self.name == "live"


@dataclass(frozen=True)
class Target:
    """Where a release goes: a site and the bucket behind it."""

    site: Site
    store: Store


def site(cfg: Config, staging: bool) -> Site:
    if staging:
        return Site("staging", cfg.publications_staging_bucket, cfg.publications_staging_url)
    return Site("live", cfg.publications_bucket, cfg.publications_url)


def target(cfg: Config, staging: bool) -> Target:
    s = site(cfg, staging)
    key_id, secret = cfg.publications_credentials()
    return Target(s, open_bucket(cfg, s.bucket, key_id, secret))


@dataclass(frozen=True)
class PushOptions:
    replace: bool = False  # staging only: overwrite a released version
    allow: tuple[str, ...] = ()  # strings the privacy scan may let through
    feature: str | None = None  # an HTML page shown live on the publication's page
    also_for: tuple[str, ...] = ()  # SLUG[=PAGE]: other publications this SI serves


@dataclass(frozen=True)
class Plan:
    folder: Path
    slug: str
    version: int
    target: Target
    files: list[FileEntry]
    skipped: list[str]  # hidden and system files left out
    warnings: list[Issue]
    feature: str | None
    covers: list[dict[str, Any]]  # other publications this SI serves, and their pages
    replace_existing: bool  # staging --replace of a released version
    existing: list[str]  # keys already under the prefix (an interrupted push, or --replace)

    @property
    def site(self) -> Site:
        return self.target.site

    @property
    def prefix(self) -> str:
        return f"{self.slug}/v{self.version}/"

    @property
    def url(self) -> str:
        return si_url(self.site.url, self.slug, self.version)

    @property
    def total_bytes(self) -> int:
        return sum(f.size for f in self.files)

    def describe(self) -> str:
        lines = [
            f"  {len(self.files):,} files, {format_bytes(self.total_bytes)}, "
            f"to the {self.site.name} site",
            f"  as {self.url}",
        ]
        if any(f.path == "index.html" for f in self.files):
            lines.append("  index.html is the version's front page")
        if self.feature:
            lines.append(f"  {self.feature} is shown live on the publication's page")
        for c in self.covers:
            pages = ", ".join(c["pages"]) or "the front page"
            lines.append(f"  also the SI of {c['slug']} ({pages})")
        if self.replace_existing:
            lines.append("  replacing the version already on staging")
        elif self.existing:
            lines.append(
                f"  finishing an interrupted push ({len(self.existing):,} files already there)"
            )
        return "\n".join(lines)


def collect(folder: Path) -> tuple[list[str], list[str], list[Issue]]:
    """The files to publish (sorted, relative POSIX paths), the ones skipped, and problems."""
    if not folder.is_dir():
        raise PublishingError(f"{folder} is not a folder")
    files: list[str] = []
    skipped: list[str] = []
    issues: list[Issue] = []
    paths = sorted(folder.rglob("*"))
    exports = qcstore_exports(folder, paths)
    for p in paths:
        rel = p.relative_to(folder).as_posix()
        parts = rel.split("/")
        export = any(rel.startswith(f"{root}/") or not root for root in exports)
        listing = export and parts[-1] == QCSTORE_LISTING and not p.is_symlink()
        hidden = parts[:-1] if listing else parts
        if any(part.startswith(".") or part in SKIPPED_NAMES for part in hidden):
            if p.is_file() or p.is_symlink():
                skipped.append(rel)
            continue
        if p.is_symlink():
            issues.append(
                error("files", "symbolic links can't be published; copy the file in", rel)
            )
            continue
        if not p.is_file():
            continue
        if len(parts) == 1 and (parts[0] in TOOL_FILES or parts[0].startswith("_release")):
            issues.append(
                error("files", f"{parts[0]} is a name the tool writes; rename this file", rel)
            )
            continue
        bad = BAD_NAME_CHARS.replace("%", "") if export else BAD_NAME_CHARS  # qcstore's %XX
        if any(c in rel for c in bad) or rel != rel.strip():
            issues.append(error("files", 'rename it: ? # % \\ " < > break links', rel))
            continue
        files.append(rel)
    if not files and not issues:
        issues.append(error("files", "no files to publish", str(folder)))
    return files, skipped, issues


def qcstore_exports(folder: Path, paths: Iterable[Path]) -> list[str]:
    """The folders (relative; "" for `folder` itself) that hold a qcstore export: a
    manifest.json that qcstore wrote, with the export's root .listing beside it."""
    roots = []
    for p in paths:
        if p.name != QCSTORE_MANIFEST or not (p.parent / QCSTORE_LISTING).is_file():
            continue
        try:
            manifest = json.loads(p.read_bytes())
        except (OSError, ValueError):
            continue
        if isinstance(manifest, dict) and "qcstore" in manifest and "root" in manifest:
            rel = p.parent.relative_to(folder).as_posix()
            roots.append("" if rel == "." else rel)
    return roots


def check_slug_version(slug: str, version: int) -> None:
    if not SLUG_RE.match(slug):
        raise PublishingError(
            f"{slug!r} is not a Stacks slug: use the publication's slug from its address, "
            "lowercase letters, digits and single hyphens (e.g. result-claisen-chair-boat)"
        )
    if version < 1:
        raise PublishingError(
            "versions start at 1, matching the publication's version on The Stacks"
        )


def _scan_batch(args: tuple[Path, list[str], list[str], list[str]]) -> list[Issue]:
    folder, files, hosts, allow = args
    return privacy.scan(folder, files, hosts, allow, strict=True)


def _scan(folder: Path, files: list[str], hosts: list[str], allow: list[str]) -> list[Issue]:
    """The strict privacy scan, in parallel processes for big folders."""
    if len(files) < PARALLEL_SCAN_MIN:
        return privacy.scan(folder, files, hosts, allow, strict=True)
    batches = [(folder, files[i : i + 1000], hosts, allow) for i in range(0, len(files), 1000)]
    issues: list[Issue] = []
    with ProcessPoolExecutor(max_workers=min(32, os.cpu_count() or 4)) as pool:
        for got in pool.map(_scan_batch, batches):
            issues += got
    return issues


def entry_pages(files: Iterable[FileEntry]) -> list[dict[str, Any]]:
    """The HTML pages a reader starts from, for the publication's page: those at the top
    level, each folder's index.html, and the pages of small folders (like s/). Not the
    thousands of generated pages under a folder like reactions/."""
    html = [f for f in files if f.path.lower().endswith((".html", ".htm"))]
    per_dir = collections.Counter(f.path.rsplit("/", 1)[0] for f in html if "/" in f.path)

    def keep(f: FileEntry) -> bool:
        parts = f.path.split("/")
        if len(parts) == 1:
            return True
        return len(parts) == 2 and (parts[1] == "index.html" or per_dir[parts[0]] <= 50)

    pages = [f for f in html if keep(f)]
    pages.sort(key=lambda f: (f.path != "index.html", f.path.count("/"), f.path))
    return [{"path": f.path, "title": f.title} for f in pages[:PAGES_MAX]]


def parse_covers(values: list[str], slug: str, files: list[str]) -> list[dict[str, Any]]:
    """`--also-for SLUG[=PAGE]` values, grouped by slug in the order given."""
    out: dict[str, list[str]] = {}
    for value in values:
        other, _, page = value.partition("=")
        if not SLUG_RE.match(other):
            raise PublishingError(f"--also-for {value}: {other!r} is not a Stacks slug")
        if other == slug:
            raise PublishingError(f"--also-for {value}: that's the slug being released")
        if page and page.split("#", 1)[0] not in files:
            raise PublishingError(
                f"--also-for {value}: no page {page.split('#', 1)[0]} in the folder"
            )
        pages = out.setdefault(other, [])
        if page and page not in pages:
            pages.append(page)
    return [{"slug": k, "pages": v} for k, v in out.items()]


def plan(
    folder: Path,
    slug: str,
    version: int,
    target: Target,
    *,
    internal_hosts: list[str],
    options: PushOptions = PushOptions(),  # noqa: B008 (frozen, so safe as a default)
) -> Plan:
    """Check a folder for release as <slug>/v<version>/ and describe what would go up.
    Raises PublishingError, with issues, for anything that has to change first."""
    check_slug_version(slug, version)
    prefix = f"{slug}/v{version}/"
    existing = [k for k in target.store.list(prefix) if k != prefix + CLAIM]
    replace_existing = prefix + RELEASE in existing
    if replace_existing and target.site.live:
        raise PublishingError(
            f"{slug} v{version} is released and can't change. Push the corrected files as "
            f"v{version + 1} with the publication's next Stacks version."
        )
    if replace_existing and not options.replace:
        raise PublishingError(
            f"{slug} v{version} is already on staging: pass --replace to overwrite it"
        )

    files, skipped, issues = collect(folder)
    issues += _scan(folder, files, internal_hosts, list(options.allow))
    if has_errors(issues):
        raise PublishingError("fix these first", issues)
    feature = options.feature
    if feature is not None and feature not in files:
        raise PublishingError(f"--feature {feature}: no such file in {folder}")
    if feature is not None and not is_html(feature):
        raise PublishingError(f"--feature {feature}: the featured file must be an HTML page")
    covers = parse_covers(list(options.also_for), slug, files)

    with ThreadPoolExecutor(max_workers=16) as pool:
        entries = list(pool.map(lambda rel: FileEntry.of(folder, rel, with_title=True), files))
    return Plan(
        folder=folder,
        slug=slug,
        version=version,
        target=target,
        files=entries,
        skipped=skipped,
        warnings=issues,
        feature=feature,
        covers=covers,
        replace_existing=replace_existing,
        existing=existing,
    )


def _release_doc(
    slug: str,
    version: int,
    site_name: str,
    files: list[dict[str, Any]],
    *,
    publisher: str | None,
    feature: str | None,
    covers: list[dict[str, Any]],
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    entries = [FileEntry.from_release(f) for f in files]
    doc: dict[str, Any] = {
        "schema": SCHEMA,
        "slug": slug,
        "version": version,
        "site": site_name,
        "released": now(),
        "publisher": publisher,
        "tool": TOOL,
        "entry": "index.html" if any(f["path"] == "index.html" for f in files) else None,
        "feature": feature,
        "file_count": len(files),
        "total_bytes": sum(int(f["size"]) for f in files),
        "pages": entry_pages(entries),
    }
    if covers:
        doc["covers"] = covers
    if extra:
        doc.update(extra)
    if len(files) <= INLINE_FILES_MAX:
        doc["files"] = files
    else:
        doc["files_list"] = FILES_LIST
    return doc


def _claim(store: Store, prefix: str, publisher: str | None, resume: bool) -> str:
    """Take a live version for this run before writing anything, so two runs can't
    interleave their files. Returns this run's claim id."""
    claim_id = uuid.uuid4().hex
    body = json.dumps({"id": claim_id, "publisher": publisher, "started": now(), "tool": TOOL})
    key = prefix + CLAIM
    try:
        store.put_bytes(key, body.encode(), JSON_TYPE, if_none_match=True)
        return claim_id
    except PreconditionFailed:
        pass
    got = store.get(key)
    held = json.loads(got[0]) if got else {}
    if not resume:
        raise PublishingError(
            f"{prefix} is being released by {held.get('publisher') or 'someone else'} "
            f"(started {held.get('started', '?')}), or that run stopped. If you're sure it isn't "
            "running any more, pass --resume to take it over."
        )
    try:
        if got is None:
            store.put_bytes(key, body.encode(), JSON_TYPE, if_none_match=True)
        else:
            store.put_bytes(key, body.encode(), JSON_TYPE, if_match=got[1])
    except PreconditionFailed as exc:
        raise PublishingError(f"someone else took over {prefix} just now") from exc
    return claim_id


def _seal(
    store: Store,
    prefix: str,
    doc: dict[str, Any],
    files: list[dict[str, Any]],
    claim_id: str | None,
) -> None:
    """Write the file list (for big versions), then _release.json, which makes the version
    visible, then drop the claim. A run whose claim was taken over seals nothing."""
    if claim_id is not None:
        got = store.get(prefix + CLAIM)
        if got is None or json.loads(got[0]).get("id") != claim_id:
            raise PublishingError(
                f"another run took {prefix} over while this one was uploading; nothing sealed"
            )
    if "files_list" in doc:
        lines = "".join(json.dumps(f, ensure_ascii=False) + "\n" for f in files)
        store.put_bytes(
            f"{prefix}{FILES_LIST}", gzip.compress(lines.encode(), 6), "application/gzip"
        )
    data = (json.dumps(doc, indent=1, ensure_ascii=False) + "\n").encode()
    try:
        store.put_bytes(f"{prefix}{RELEASE}", data, JSON_TYPE, if_none_match=True)
    except PreconditionFailed as exc:
        raise PublishingError(
            f"{doc['slug']} v{doc['version']} was released by another run while this one ran; "
            "check the version before linking it"
        ) from exc
    if claim_id is not None:
        store.delete(prefix + CLAIM)


def _release_claim(store: Store, prefix: str, claim_id: str | None) -> None:
    """After a failed run, give the version back, so the same command can simply be run
    again (unless another run has taken it over meanwhile)."""
    if claim_id is None:
        return
    got = store.get(prefix + CLAIM)
    if got is not None and json.loads(got[0]).get("id") == claim_id:
        store.delete(prefix + CLAIM)


def run_parallel(
    jobs: list[Any],
    fn: Callable[[Any], Any],
    *,
    workers: int,
    progress: Callable[[str], None],
    verb: str,
) -> list[Any]:
    """Run fn over jobs in threads, in order, reporting every 1,000 and at the end."""
    out = []
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        for i, result in enumerate(pool.map(fn, jobs), 1):
            out.append(result)
            if i % 1000 == 0 or i == len(jobs):
                progress(f"  {verb} {i:,}/{len(jobs):,}")
    return out


def push(
    p: Plan,
    *,
    publisher: str | None,
    resume: bool = False,
    progress: Callable[[str], None] = lambda _msg: None,
    workers: int = WORKERS,
) -> dict[str, Any]:
    """Upload the plan's files in parallel, then seal the version with its _release.json."""
    store = p.target.store
    claim_id = None
    if p.site.live:
        if store.head(p.prefix + RELEASE) is not None:
            raise PublishingError(f"{p.slug} v{p.version} was released meanwhile; nothing uploaded")
        claim_id = _claim(store, p.prefix, publisher, resume)
    try:
        return _upload_and_seal(p, store, claim_id, publisher, progress, workers)
    except BaseException:
        _release_claim(store, p.prefix, claim_id)
        raise


def _upload_and_seal(
    p: Plan,
    store: Store,
    claim_id: str | None,
    publisher: str | None,
    progress: Callable[[str], None],
    workers: int,
) -> dict[str, Any]:
    if p.replace_existing:
        store.delete(p.prefix + RELEASE)  # unpublish first, so the site never mixes versions
    wanted = {p.prefix + f.path for f in p.files}
    stale = [k for k in p.existing if k not in wanted and k != p.prefix + RELEASE]
    run_parallel(stale, store.delete, workers=workers, progress=progress, verb="deleted")
    run_parallel(
        p.files,
        lambda f: store.put_file(
            p.prefix + f.path, p.folder / f.path, f.content_type, {"sha256": f.sha256}
        ),
        workers=workers,
        progress=progress,
        verb="uploaded",
    )
    files = [f.release_entry() for f in p.files]
    doc = _release_doc(
        p.slug,
        p.version,
        p.site.name,
        files,
        publisher=publisher,
        feature=p.feature,
        covers=p.covers,
    )
    _seal(store, p.prefix, doc, files, claim_id)
    return doc


def release_files(store: Store, prefix: str, doc: dict[str, Any]) -> list[dict[str, Any]]:
    """A released version's file list, inline or from its _files.jsonl.gz."""
    if "files" in doc:
        return list(doc["files"])
    got = store.get(f"{prefix}{doc.get('files_list', FILES_LIST)}")
    if got is None:
        raise PublishingError(f"{prefix}: the file list {doc.get('files_list')} is missing")
    return [json.loads(line) for line in gzip.decompress(got[0]).decode().splitlines() if line]


def promote(
    cfg: Config,
    slug: str,
    version: int,
    *,
    publisher: str | None,
    resume: bool = False,
    progress: Callable[[str], None] = lambda _msg: None,
    workers: int = WORKERS,
) -> dict[str, Any]:
    """Copy a released staging version to the live site, server-side, and seal it there."""
    check_slug_version(slug, version)
    staging, live = target(cfg, True).store, target(cfg, False)
    prefix = f"{slug}/v{version}/"
    if live.store.head(prefix + RELEASE) is not None:
        raise PublishingError(f"{slug} v{version} is already released on the live site")
    got = staging.get(prefix + RELEASE)
    if got is None:
        raise PublishingError(f"{slug} v{version} isn't released on staging: push it there first")
    src = json.loads(got[0])
    files = release_files(staging, prefix, src)
    claim_id = _claim(live.store, prefix, publisher, resume)
    try:
        return _copy_and_seal(
            staging, live, prefix, src, files, claim_id, publisher, progress, workers
        )
    except BaseException:
        _release_claim(live.store, prefix, claim_id)
        raise


def _copy_and_seal(
    staging: Store,
    live: Target,
    prefix: str,
    src: dict[str, Any],
    files: list[dict[str, Any]],
    claim_id: str,
    publisher: str | None,
    progress: Callable[[str], None],
    workers: int,
) -> dict[str, Any]:
    slug, version = src["slug"], int(src["version"])
    wanted = {prefix + f["path"] for f in files} | {prefix + CLAIM}
    stale = [k for k in live.store.list(prefix) if k not in wanted]
    run_parallel(stale, live.store.delete, workers=workers, progress=progress, verb="deleted")
    run_parallel(
        files,
        lambda f: live.store.copy_in(
            staging, prefix + f["path"], f["type"], {"sha256": f["sha256"]}, int(f["size"])
        ),
        workers=workers,
        progress=progress,
        verb="copied",
    )
    doc = _release_doc(
        slug,
        version,
        live.site.name,
        files,
        publisher=publisher,
        feature=src.get("feature"),
        covers=src.get("covers") or [],
        extra={
            "promoted_from": {
                "site": "staging",
                "released": src.get("released"),
                "publisher": src.get("publisher"),
            }
        },
    )
    _seal(live.store, prefix, doc, files, claim_id)
    return doc


def releases(store: Store, slug: str | None = None) -> list[dict[str, Any]]:
    """Every released version (optionally of one slug), oldest first. Lists folder names
    only, so it stays quick however many files a version has."""
    out: list[dict[str, Any]] = []
    for sl in [slug] if slug else store.subfolders(""):
        for name in store.subfolders(f"{sl}/"):
            if re.fullmatch(r"v\d+", name):
                got = store.get(f"{sl}/{name}/{RELEASE}")
                if got is not None:
                    out.append(json.loads(got[0]))
    return sorted(out, key=lambda r: (str(r["slug"]), int(str(r["version"]))))


@dataclass(frozen=True)
class Verified:
    files: int
    hashed: int  # files whose SHA-256 was checked; the rest by size only
    problems: list[str]


def verify(
    store: Store,
    slug: str,
    version: int,
    *,
    full: bool = False,
    workers: int = WORKERS,
) -> Verified:
    """Check a released version against its file list: every file present with its size,
    and the SHA-256 of each file up to 512 MB in versions of up to 2,000 files (of every
    file with full=True). Hashes stream from the store, in parallel."""
    prefix = f"{slug}/v{version}/"
    got = store.get(prefix + RELEASE)
    if not got:
        return Verified(0, 0, [f"{slug} v{version} is not released"])
    files = release_files(store, prefix, json.loads(got[0]))
    sizes = store.sizes(prefix)
    problems: list[str] = []
    to_hash = []
    hash_small = full or len(files) <= INLINE_FILES_MAX
    for f in files:
        key = prefix + f["path"]
        if key not in sizes:
            problems.append(f"missing: {f['path']}")
        elif sizes[key] != int(f["size"]):
            problems.append(f"size differs: {f['path']}")
        elif full or (hash_small and int(f["size"]) <= HASH_LIMIT):
            to_hash.append(f)
    digests = run_parallel(
        to_hash,
        lambda f: store.sha256(prefix + f["path"]),
        workers=workers,
        progress=lambda _m: None,
        verb="hashed",
    )
    problems += [
        f"checksum differs: {f['path']}"
        for f, d in zip(to_hash, digests, strict=True)
        if d != f["sha256"]
    ]
    return Verified(len(files), len(to_hash), problems)


def warn_unused(p: Plan) -> list[Issue]:
    """Gentle hints that don't block a push."""
    hints: list[Issue] = []
    if not any(f.path == "index.html" for f in p.files):
        hints.append(warning("files", "no index.html: the version's address will show a file list"))
    gz = [f.path for f in p.files if f.path.lower().endswith(".csv.gz")]
    for path in gz[:3]:
        hints.append(
            warning("files", "ship tables as .csv or .csv.zip; macOS misreads .csv.gz", path)
        )
    return hints
