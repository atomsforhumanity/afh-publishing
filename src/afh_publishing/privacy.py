"""Scan everything that would be published for things that should stay private.

Errors block publishing: home paths, private network addresses, tailnet names, internal
host names, credentials. Warnings (emails, /tmp paths) are shown and allowed. Archives
(.gz, .xz, .bz2, .zip, .tar.*) are scanned inside, whole, however big: files are read as
streams in chunks, so a multi-gigabyte archive of a dataset is scanned without being loaded.
`privacy_allow` in finding.yaml lists exact strings that are fine to publish.
"""

from __future__ import annotations

import bz2
import codecs
import contextlib
import getpass
import gzip
import io
import lzma
import re
import socket
import tarfile
import zipfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any

from afh_publishing.issues import Issue, error, warning

CHUNK = 8 * 1024**2  # bytes of text scanned at a time
OVERLAP = 4096  # characters carried into the next chunk, so a match across chunks is found
NESTED_ZIP_LIMIT = 256 * 1024**2  # a zip inside a stream is read into memory up to this size
MAX_DEPTH = 3  # archives inside archives
MAX_REPORTS_PER_FILE = 3


@dataclass(frozen=True)
class Pattern:
    name: str
    regex: re.Pattern[str]
    blocking: bool


def patterns(internal_hosts: list[str], strict: bool = False) -> list[Pattern]:
    """The patterns to scan for. `strict` (supporting information for publications.afh.org)
    also blocks machine paths such as /nvme1/... and /srv/..., and makes /tmp paths errors."""
    octet = r"(?:25[0-5]|2[0-4]\d|1?\d?\d)"
    pats = [
        Pattern("home path", re.compile(r"(?:/home|/Users)/(?!runner\b)[a-z_][\w.-]*"), True),
        Pattern(
            "private network address",
            re.compile(
                rf"(?<![\w.=<>~@-])(?:10\.{octet}|192\.168|172\.(?:1[6-9]|2\d|3[01])"
                rf"|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.{octet}\.{octet}(?![\d.])"
            ),
            True,
        ),
        Pattern("tailnet name", re.compile(r"\b[\w-]+\.ts\.net\b", re.I), True),
        Pattern(
            "credential",
            re.compile(
                # Not inside a longer base64 run: embedded binary data (e.g. orbital volumes in
                # a 3D viewer) contains "AKIA" and friends by chance. An AWS key id is exactly
                # 20 characters.
                r"(?<![A-Za-z0-9+/])(?:"
                r"(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9+/])"
                r"|(?:ghp_|gho_|github_pat_|sk-ant-|xox[bpas]-)[A-Za-z0-9_\-]{12,}"
                r")"
                r"|-----BEGIN [A-Z ]*PRIVATE KEY-----"
            ),
            True,
        ),
        Pattern(
            "email address", re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b", re.I), False
        ),
        Pattern("temporary path", re.compile(r"(?<![\w/])/tmp/[\w.-]+"), strict),
    ]
    if strict:
        pats.append(
            Pattern(
                "machine path",
                re.compile(r"(?<![\w/.:~-])/(?:nvme\d+|srv|scratch|mnt|var/tmp|run/user)/[\w.-]+"),
                True,
            )
        )
    # AFH's compute nodes are afh-c01, afh-c02, ...: all of them, including ones added later.
    pats.append(Pattern("internal name", re.compile(r"(?<![\w-])afh-c\d+(?![\w-])", re.I), True))
    hosts = [h for h in internal_hosts if h]
    with contextlib.suppress(OSError):
        hosts.append(socket.gethostname().split(".")[0])
    try:
        user = getpass.getuser()
    except (KeyError, OSError):  # no login name (some containers)
        user = ""
    if len(user) > 3 and user not in {"user", "root", "admin", "runner"}:
        hosts.append(user)
    hosts = sorted({h for h in hosts if len(h) > 2}, key=len, reverse=True)
    if hosts:
        joined = "|".join(re.escape(h) for h in hosts)
        pats.append(
            Pattern("internal name", re.compile(rf"(?<![\w-])(?:{joined})(?![\w-])", re.I), True)
        )
    return pats


@dataclass(frozen=True)
class Text:
    """A piece of a file's text: `label` names the file (and archive members as a!b), `text`
    starts at line `line`, and matches starting before `skip` were reported with the piece
    before."""

    label: str
    text: str
    line: int
    skip: int


@dataclass(frozen=True)
class Unscanned:
    """A part of a file that could not be scanned, and why."""

    label: str
    reason: str


COMPRESSED: dict[str, Callable[[IO[bytes]], Any]] = {
    ".gz": lambda f: gzip.GzipFile(fileobj=f),
    ".xz": lzma.LZMAFile,
    ".bz2": bz2.BZ2File,
}


def _seekable(fh: IO[bytes]) -> bool:
    """Whether a stream can seek. A member of a tar stream raises instead of saying no."""
    try:
        return bool(fh.seekable())
    except (AttributeError, OSError):
        return False


def _is_tar(lower: str) -> bool:
    return lower.endswith((".tar", ".tgz", ".tbz2", ".txz")) or ".tar." in lower


def _pieces(label: str, fh: IO[bytes]) -> Iterator[Text]:
    """A stream's text in chunks; nothing if it looks binary."""
    data = fh.read(CHUNK)
    if b"\x00" in data[:8192]:
        return
    decode = codecs.getincrementaldecoder("utf-8")(errors="replace").decode
    carry, line = "", 1
    while data:
        text = carry + decode(data)
        yield Text(label, text, line, len(carry))
        cut = max(len(text) - OVERLAP, 0)
        line += text.count("\n", 0, cut)
        carry = text[cut:]
        data = fh.read(CHUNK)


def _texts(label: str, fh: IO[bytes], depth: int = 0) -> Iterator[Text | Unscanned]:
    """The text of a file given as a stream, looking inside archives and compressed files."""
    lower = label.rsplit("!", 1)[-1].lower()  # decide by this member's own name
    try:
        if depth < MAX_DEPTH and _is_tar(lower):
            with tarfile.open(fileobj=fh, mode="r|*") as tf:  # a stream: no seeking
                for member in tf:
                    inner = tf.extractfile(member) if member.isfile() else None
                    if inner:
                        yield from _texts(f"{label}!{member.name}", inner, depth + 1)
            return
        if depth < MAX_DEPTH and lower.endswith(".zip"):
            if not _seekable(fh):  # inside another archive: zip needs to seek
                data = fh.read(NESTED_ZIP_LIMIT + 1)
                if len(data) > NESTED_ZIP_LIMIT:
                    yield Unscanned(label, "a zip this big inside an archive isn't scanned")
                    return
                fh = io.BytesIO(data)
            with zipfile.ZipFile(fh) as zf:
                for info in zf.infolist():
                    if not info.is_dir():
                        with zf.open(info) as inner:
                            yield from _texts(f"{label}!{info.filename}", inner, depth + 1)
            return
        for ext, opener in COMPRESSED.items():
            if depth < MAX_DEPTH and lower.endswith(ext):
                with opener(fh) as inner:
                    yield from _texts(label[: -len(ext)], inner, depth + 1)
                return
        yield from _pieces(label, fh)
    except (OSError, EOFError, lzma.LZMAError, tarfile.TarError, zipfile.BadZipFile) as exc:
        yield Unscanned(label, f"could not be read to the end ({type(exc).__name__})")


def scan(
    bundle_dir: Path,
    files: list[str],
    internal_hosts: list[str],
    allow: list[str],
    strict: bool = False,
) -> list[Issue]:
    pats = patterns(internal_hosts, strict)
    allow_hint = (
        "pass --allow with it if it is fine to publish"
        if strict
        else "add to privacy_allow if it is fine to publish"
    )
    allowed = [a for a in allow if a]
    issues: list[Issue] = []
    for rel in files:
        with (bundle_dir / rel).open("rb") as fh:
            issues += _scan_file(rel, fh, pats, allowed, allow_hint)
    return issues


def _scan_file(
    rel: str, fh: IO[bytes], pats: list[Pattern], allowed: list[str], allow_hint: str
) -> list[Issue]:
    """One file's issues: at most MAX_REPORTS_PER_FILE hits, and every part not scanned."""
    issues: list[Issue] = []
    reported = 0
    for piece in _texts(rel, fh):
        if isinstance(piece, Unscanned):
            issues.append(warning("privacy", f"{piece.reason}; check it yourself", piece.label))
            continue
        if reported >= MAX_REPORTS_PER_FILE:
            continue  # keep reading, for the parts that can't be scanned
        for pat in pats:
            for m in pat.regex.finditer(piece.text):
                if m.start() < piece.skip:
                    continue  # reported with the previous piece
                hit = m.group(0)
                if any(a in hit or hit in a for a in allowed):
                    continue
                line = piece.line + piece.text.count("\n", 0, m.start())
                make = error if pat.blocking else warning
                issues.append(
                    make("privacy", f"{pat.name} {hit!r} ({allow_hint})", f"{piece.label}:{line}")
                )
                reported += 1
                if reported >= MAX_REPORTS_PER_FILE:
                    break
            if reported >= MAX_REPORTS_PER_FILE:
                break
    return issues
