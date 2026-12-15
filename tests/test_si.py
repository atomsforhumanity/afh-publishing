"""afh-publish si: write-once SI versions for publications.afh.org, against a local folder."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from afh_publishing import cli, si
from afh_publishing.config import Config
from afh_publishing.errors import PublishingError
from afh_publishing.store import FileStore

SLUG = "result-claisen-chair-boat"


def make_si(root: Path, figure: str = "<p>figure</p>") -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "index.html").write_text("<!doctype html><meta charset=utf-8><h1>SI</h1>")
    (root / "figure-tour.html").write_text(
        f"<!doctype html><meta charset=utf-8><title>Tour of the\n  chair &amp; boat TSs</title>{figure}"
    )
    (root / "data").mkdir(exist_ok=True)
    (root / "data" / "barriers.csv").write_text("reaction,barrier_kcal\nchair,30.1\nboat,35.4\n")
    (root / "refs.bib").write_text("@article{x, title={T}}\n")
    (root / ".DS_Store").write_bytes(b"\x00junk")
    return root


@pytest.fixture
def cfg(tmp_path: Path) -> Config:
    c = Config(store=f"file:{tmp_path / 'buckets'}", publisher="Ada Example")
    c.internal_hosts = ["afh-services", "afh-c01"]
    return c


def run(store: str, *argv: str) -> int:
    # A settings file that doesn't exist: defaults only, never the user's real config.
    return cli.main(["--config", "/nonexistent/afh-findings.toml", "--store", store, *argv])


def stores(cfg: Config) -> tuple[FileStore, FileStore]:
    live, staging = si.target(cfg, staging=False).store, si.target(cfg, staging=True).store
    assert isinstance(live, FileStore) and isinstance(staging, FileStore)
    return live, staging


def content_type(store: FileStore, key: str) -> str | None:
    info = store.head(key)
    assert info is not None, key
    return info.content_type


def plan(
    cfg: Config,
    folder: Path,
    *,
    version: int = 1,
    slug: str = SLUG,
    staging: bool = False,
    **options: Any,
) -> si.Plan:
    opts: dict[str, Any] = {k: tuple(v) if isinstance(v, list) else v for k, v in options.items()}
    return si.plan(
        folder,
        slug,
        version,
        si.target(cfg, staging),
        internal_hosts=cfg.internal_hosts,
        options=si.PushOptions(**opts),
    )


def test_push_releases_once_with_types_and_checksums(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    live, _ = stores(cfg)
    with pytest.raises(PublishingError, match="no such file"):
        plan(cfg, folder, feature="nope.html")
    with pytest.raises(PublishingError, match="must be an HTML page"):
        plan(cfg, folder, feature="refs.bib")
    p = plan(cfg, folder, feature="figure-tour.html")
    assert [f.path for f in p.files] == [
        "data/barriers.csv",
        "figure-tour.html",
        "index.html",
        "refs.bib",
    ]
    assert p.skipped == [".DS_Store"]
    release = si.push(p, publisher=cfg.publisher)
    assert release["entry"] == "index.html"
    assert release["feature"] == "figure-tour.html"
    titles = {f["path"]: f.get("title") for f in release["files"]}
    assert titles["figure-tour.html"] == "Tour of the chair & boat TSs"
    assert titles["data/barriers.csv"] is None
    assert content_type(live, f"{SLUG}/v1/figure-tour.html") == "text/html; charset=utf-8"
    assert content_type(live, f"{SLUG}/v1/data/barriers.csv") == "text/csv; charset=utf-8"
    assert content_type(live, f"{SLUG}/v1/refs.bib") == "text/x-bibtex; charset=utf-8"
    assert si.verify(live, SLUG, 1).problems == []
    rels = si.releases(live)
    assert [(r["slug"], r["version"], r["site"]) for r in rels] == [(SLUG, 1, "live")]

    # A released live version can't change, even with --replace.
    with pytest.raises(PublishingError, match="released and can't change"):
        plan(cfg, folder, replace=True)
    # The next version is fine.
    si.push(plan(cfg, folder, version=2), publisher=None)
    assert [r["version"] for r in si.releases(live, SLUG)] == [1, 2]


def test_interrupted_push_is_invisible_and_can_finish(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    live, _ = stores(cfg)
    # Half an upload: files but no _release.json, plus a stray file the new push doesn't have.
    live.put_bytes(f"{SLUG}/v1/index.html", b"old", "text/html; charset=utf-8")
    live.put_bytes(f"{SLUG}/v1/stray.txt", b"stray", "text/plain; charset=utf-8")
    assert si.releases(live) == []
    p = plan(cfg, folder)
    assert "interrupted" in p.describe()
    si.push(p, publisher=None)
    assert live.get(f"{SLUG}/v1/stray.txt") is None
    assert si.verify(live, SLUG, 1).problems == []


def test_staging_replaces_only_with_replace(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    _, staging = stores(cfg)
    si.push(plan(cfg, folder, staging=True), publisher=None)
    with pytest.raises(PublishingError, match="--replace"):
        plan(cfg, folder, staging=True)
    (folder / "figure-tour.html").write_text("<!doctype html><meta charset=utf-8>new")
    (folder / "refs.bib").unlink()
    p = plan(cfg, folder, staging=True, replace=True)
    assert p.replace_existing
    si.push(p, publisher=None)
    got = staging.get(f"{SLUG}/v1/figure-tour.html")
    assert got is not None and got[0].endswith(b"new")
    assert staging.get(f"{SLUG}/v1/refs.bib") is None
    assert si.verify(staging, SLUG, 1).problems == []


@pytest.mark.parametrize(
    "leak",
    [
        "/nvme1/linus-data/runs/42/out.json",
        "192.168.8.6:5000/linus:latest",
        "/srv/jobs/colton/run-7",
        "/tmp/fill/abc",
        "/home/colton/dev/x.py",
        "afh-c01",
        "afh-c04",  # every compute node, not only those in internal_hosts
    ],
)
def test_privacy_scan_blocks_machine_details(tmp_path: Path, cfg: Config, leak: str) -> None:
    folder = make_si(tmp_path / "si", figure=f'<script>var env={{"path":"{leak}"}}</script>')
    _live, _ = stores(cfg)
    with pytest.raises(PublishingError) as exc:
        plan(cfg, folder)
    assert any(i.level == "error" for i in exc.value.issues)
    # --allow lets a reviewed string through.
    plan(cfg, folder, allow=[leak])


def test_scan_leaves_urls_alone(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(
        tmp_path / "si",
        figure='<a href="https://example.org/srv/data/mnt/x">ok</a> <a href="data/x.csv">x</a>',
    )
    _live, _ = stores(cfg)
    plan(cfg, folder)


@pytest.mark.parametrize("slug", ["Result-X", "result_x", "-x", "x--y", "../x", ""])
def test_bad_slugs(tmp_path: Path, cfg: Config, slug: str) -> None:
    _live, _ = stores(cfg)
    with pytest.raises(PublishingError, match="slug"):
        plan(cfg, make_si(tmp_path / "si"), slug=slug)


def test_reserved_and_awkward_names(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    (folder / "_release.json").write_text("{}")
    (folder / "what?.html").write_text("x")
    _live, _ = stores(cfg)
    with pytest.raises(PublishingError) as exc:
        plan(cfg, folder)
    where = {i.path for i in exc.value.issues}
    assert {"_release.json", "what?.html"} <= where


def make_qcstore_export(root: Path) -> Path:
    """The shape of `qcstore export`'s output: a .listing per folder, manifest.json at the
    root, blobs named with %XX escapes."""
    blobs = root / "records" / "k1" / "3f" / "3f9a" / "runs" / "r1" / "blobs"
    blobs.mkdir(parents=True)
    (blobs / "output.results.files.a%2Etxt").write_text("hello\n")
    tags = blobs.parent.parent.parent / "tags"
    tags.mkdir()
    (tags / "validation").write_bytes(b"")
    for d in [root, *(p for p in root.rglob("*") if p.is_dir())]:
        (d / ".listing").write_text('{"files": {}}\n')
    (root / "manifest.json").write_text('{"format": 1, "qcstore": "0.2.0", "root": "ab12"}\n')
    (root / "index.sqlite").write_bytes(b"SQLite format 3\x00")
    return root


def test_qcstore_export_goes_up_as_written(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    make_qcstore_export(folder / "store")
    (folder / "store" / ".DS_Store").write_bytes(b"\x00junk")
    (folder / "store" / ".cache").mkdir()
    (folder / "store" / ".cache" / ".listing").write_text("{}")
    p = plan(cfg, folder)
    paths = [f.path for f in p.files]
    assert "store/.listing" in paths
    assert "store/records/k1/3f/3f9a/runs/r1/blobs/.listing" in paths
    assert "store/records/k1/3f/3f9a/runs/r1/blobs/output.results.files.a%2Etxt" in paths
    assert "store/records/k1/3f/3f9a/tags/validation" in paths  # empty files too
    assert "store/manifest.json" in paths and "store/index.sqlite" in paths
    # Other hidden files stay out, in the export too; outside it, .listing and % do as well.
    assert p.skipped == [".DS_Store", "store/.DS_Store", "store/.cache/.listing"]
    live, _ = stores(cfg)
    si.push(p, publisher=cfg.publisher)
    assert live.head(
        f"{SLUG}/v1/store/records/k1/3f/3f9a/runs/r1/blobs/output.results.files.a%2Etxt"
    )
    assert si.verify(live, SLUG, 1).problems == []


def test_listing_and_percent_only_inside_a_qcstore_export(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    (folder / ".listing").write_text("{}")
    (folder / "a%2Etxt").write_text("x")
    # A manifest.json that qcstore didn't write doesn't make its folder an export.
    other = folder / "other"
    other.mkdir()
    (other / "manifest.json").write_text('{"name": "something else"}')
    (other / ".listing").write_text("{}")
    (other / "b%2Etxt").write_text("x")
    with pytest.raises(PublishingError) as e:
        plan(cfg, folder)
    bad = {i.path for i in e.value.issues}
    assert bad == {"a%2Etxt", "other/b%2Etxt"}
    folder.joinpath("a%2Etxt").unlink()
    other.joinpath("b%2Etxt").unlink()
    assert {".listing", "other/.listing"} <= set(plan(cfg, folder).skipped)


def test_cli_dry_run_then_staging_then_live(
    tmp_path: Path, cfg: Config, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = make_si(tmp_path / "si")
    store = cfg.store
    args = ["si", "push", str(folder), "--slug", SLUG, "--version", "1", "--publisher", "Ada"]
    assert run(store, *args, "--dry-run") == 0
    out = capsys.readouterr().out
    assert "Dry run: nothing uploaded." in out and "text/csv; charset=utf-8" in out
    assert run(store, *args, "--staging") == 0
    assert "deleted after 30 days" in capsys.readouterr().out
    # Live needs --yes when not on a terminal.
    assert run(store, *args) == 1
    assert run(store, *args, "--yes") == 0
    capsys.readouterr()
    assert run(store, "si", "list", "--json") == 0
    listed = json.loads(capsys.readouterr().out)
    assert [(r["slug"], r["version"], r["site"]) for r in listed] == [(SLUG, 1, "live")]
    assert run(store, "si", "verify", SLUG, "1") == 0
    assert run(store, *args, "--yes") == 1  # released: refused


@pytest.mark.parametrize(
    ("text", "blocked"),
    [
        # Base64 of small integers (3D volume data): "AKIA" by chance inside a long run.
        ("var vol='AAAAAAAAAKIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';", False),
        ("data:application/octet-stream;base64,xQ0AKIA0123456789ABCDEFxyz+/AAAA", False),
        ("blob=AAAAASIAAAAAAAAAAAAAAAAAAAAAAAA", False),
        # Real-shaped credentials still block.
        ("AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE", True),
        ('{"key": "ASIAABCDEFGHIJKLMNOP"}', True),
        ("token: ghp_" + "a1B2" * 9, True),
        ("export ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnop", True),
        ("-----BEGIN OPENSSH PRIVATE KEY-----", True),
    ],
)
def test_credentials_but_not_base64(tmp_path: Path, cfg: Config, text: str, blocked: bool) -> None:
    folder = make_si(tmp_path / "si", figure=f"<script>{text}</script>")
    _live, _ = stores(cfg)
    if blocked:
        with pytest.raises(PublishingError) as exc:
            plan(cfg, folder)
        assert any("credential" in i.message for i in exc.value.issues)
    else:
        plan(cfg, folder)


def test_large_release_lists_files_separately(
    tmp_path: Path, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(si, "INLINE_FILES_MAX", 2)
    folder = make_si(tmp_path / "si")
    (folder / "reactions" / "r1").mkdir(parents=True)
    for i in range(60):  # a big generated folder: not start pages
        (folder / "reactions" / f"r{i}.html").write_text(f"<title>Reaction {i}</title>")
    (folder / "s").mkdir()
    (folder / "s" / "claisen.html").write_text("<title>W8 Claisen · SI</title>")
    live, _ = stores(cfg)
    p = plan(cfg, folder)
    doc = si.push(p, publisher=None, workers=8)
    assert "files" not in doc and doc["files_list"] == si.FILES_LIST
    assert doc["file_count"] == len(p.files) == 65  # 4 from make_si, 60 reactions, 1 in s/
    assert [x["path"] for x in doc["pages"]] == ["index.html", "figure-tour.html", "s/claisen.html"]
    listed = si.release_files(live, f"{SLUG}/v1/", doc)
    assert {f["path"] for f in listed} == {f.path for f in p.files}
    assert si.verify(live, SLUG, 1).problems == []
    assert si.verify(live, SLUG, 1, full=True).problems == []
    # A file changed behind the tool's back is caught by size, and by hash with --full.
    key = f"{SLUG}/v1/reactions/r3.html"
    live.put_bytes(key, b"<title>Reaction 3</title>!", "text/html; charset=utf-8")
    assert si.verify(live, SLUG, 1).problems == ["size differs: reactions/r3.html"]
    live.put_bytes(key, b"<title>Reaction 9</title>", "text/html; charset=utf-8")
    assert si.verify(live, SLUG, 1).problems == []
    assert si.verify(live, SLUG, 1, full=True).problems == ["checksum differs: reactions/r3.html"]
    assert [(r["slug"], r["version"]) for r in si.releases(live)] == [(SLUG, 1)]


def test_verify_says_what_it_checked(
    tmp_path: Path, cfg: Config, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(si, "INLINE_FILES_MAX", 2)
    folder = make_si(tmp_path / "si")
    _live, _ = stores(cfg)
    si.push(plan(cfg, folder), publisher=None)
    assert run(cfg.store, "si", "verify", SLUG, "1") == 0
    assert "all 4 files are there with their recorded sizes" in capsys.readouterr().out
    assert run(cfg.store, "si", "verify", SLUG, "1", "--full") == 0
    assert "all 4 files match their checksums" in capsys.readouterr().out


def test_also_for_records_the_publications_an_si_serves(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    _live, _ = stores(cfg)
    also = [
        "result-dft-transfer=figure-tour.html#panel-b",
        "result-dft-transfer=data/barriers.csv",
        "observation-endpoints",
    ]
    p = plan(cfg, folder, also_for=also)
    assert p.covers == [
        {"slug": "result-dft-transfer", "pages": ["figure-tour.html#panel-b", "data/barriers.csv"]},
        {"slug": "observation-endpoints", "pages": []},
    ]
    assert "also the SI of result-dft-transfer" in p.describe()
    doc = si.push(p, publisher=None)
    assert doc["covers"] == p.covers
    for bad, why in [
        ("Not_A_Slug=index.html", "not a Stacks slug"),
        (f"{SLUG}=index.html", "the slug being released"),
        ("result-dft-transfer=missing.html", "no page missing.html"),
    ]:
        with pytest.raises(PublishingError, match=why):
            plan(cfg, folder, version=2, also_for=[bad])


def test_promote_copies_a_checked_staging_version_to_live(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    live, _staging = stores(cfg)
    with pytest.raises(PublishingError, match="isn't released on staging"):
        si.promote(cfg, SLUG, 1, publisher="Ada")
    p = plan(
        cfg,
        folder,
        staging=True,
        feature="figure-tour.html",
        also_for=["result-dft-transfer=index.html"],
    )
    si.push(p, publisher="Jan")
    # Something stale in the live prefix (an interrupted earlier promote) is cleared.
    live.put_bytes(f"{SLUG}/v1/stray.txt", b"x", "text/plain; charset=utf-8")
    doc = si.promote(cfg, SLUG, 1, publisher="Ada")
    assert doc["site"] == "live" and doc["publisher"] == "Ada"
    assert doc["promoted_from"]["publisher"] == "Jan"
    assert doc["feature"] == "figure-tour.html"
    assert doc["covers"] == [{"slug": "result-dft-transfer", "pages": ["index.html"]}]
    assert live.get(f"{SLUG}/v1/stray.txt") is None
    assert content_type(live, f"{SLUG}/v1/data/barriers.csv") == "text/csv; charset=utf-8"
    assert si.verify(live, SLUG, 1).problems == []
    with pytest.raises(PublishingError, match="already released on the live site"):
        si.promote(cfg, SLUG, 1, publisher="Ada")
    store = cfg.store
    assert run(store, "si", "promote", SLUG, "1", "--yes") == 1  # refused: already live


def test_live_push_claims_the_version_first(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    live, _ = stores(cfg)
    prefix = f"{SLUG}/v1/"
    # Another run holds the version (or stopped part way).
    si._claim(live, prefix, "Jan", resume=False)
    with pytest.raises(PublishingError, match="--resume"):
        si.push(plan(cfg, folder), publisher="Ada")
    assert live.get(prefix + si.RELEASE) is None
    # Taking it over finishes the release and drops the claim.
    si.push(plan(cfg, folder), publisher="Ada", resume=True)
    assert live.get(prefix + si.RELEASE) is not None
    assert live.get(prefix + si.CLAIM) is None
    assert si.verify(live, SLUG, 1).problems == []


def test_a_run_whose_claim_was_taken_over_seals_nothing(tmp_path: Path, cfg: Config) -> None:
    live, _ = stores(cfg)
    prefix = f"{SLUG}/v1/"
    mine = si._claim(live, prefix, "Ada", resume=False)
    si._claim(live, prefix, "Jan", resume=True)  # someone else takes over meanwhile
    doc = {"slug": SLUG, "version": 1}
    with pytest.raises(PublishingError, match=r"took .* over"):
        si._seal(live, prefix, doc, [], mine)
    assert live.get(prefix + si.RELEASE) is None


def test_staging_needs_no_claim_and_names_are_reserved(tmp_path: Path, cfg: Config) -> None:
    folder = make_si(tmp_path / "si")
    _, staging = stores(cfg)
    si.push(plan(cfg, folder, staging=True), publisher="Ada")
    assert staging.get(f"{SLUG}/v1/{si.CLAIM}") is None
    (folder / si.CLAIM).write_text("{}")
    with pytest.raises(PublishingError) as exc:
        plan(cfg, folder, staging=True, replace=True)
    assert any(i.path == si.CLAIM for i in exc.value.issues)


def test_storage_errors_are_one_line_not_a_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from botocore.exceptions import NoCredentialsError

    def boom(_args: object) -> int:
        raise NoCredentialsError()

    # register() looks the command up when the parser is built, so the patch applies.
    monkeypatch.setattr("afh_publishing.cli.si.cmd_si_list", boom)
    rc = cli.main(["si", "list"])
    assert rc == 1
    assert capsys.readouterr().err.startswith("storage error: Unable to locate credentials")


def test_a_failed_live_push_gives_its_claim_back(
    tmp_path: Path, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = make_si(tmp_path / "si")
    live, _ = stores(cfg)

    def broken(*_a: Any, **_k: Any) -> None:
        raise OSError("network down")

    monkeypatch.setattr(FileStore, "put_file", broken)
    with pytest.raises(OSError):
        si.push(plan(cfg, folder), publisher="Ada")
    assert live.get(f"{SLUG}/v1/{si.CLAIM}") is None
    monkeypatch.undo()
    si.push(plan(cfg, folder), publisher="Ada")  # the same command, no --resume needed
    assert si.verify(live, SLUG, 1).problems == []


def test_big_archives_are_scanned_whole(
    tmp_path: Path, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    import gzip
    import io
    import tarfile
    import zipfile

    from afh_publishing import privacy

    # Small chunks, so these files span many: a leak far into a file, one across a chunk
    # boundary, and one deep inside nested archives must all be found, once each.
    monkeypatch.setattr(privacy, "CHUNK", 1000)
    monkeypatch.setattr(privacy, "OVERLAP", 100)
    folder = make_si(tmp_path / "si")
    rows = b"x,y\n" * 5000
    leak = b"/home/someone/run1\n"
    (folder / "data" / "big.csv.gz").write_bytes(gzip.compress(rows + leak))
    at_boundary = b"a" * 990 + b" /home/someone/run2\n"
    (folder / "data" / "boundary.txt").write_bytes(at_boundary)

    inner_zip = io.BytesIO()
    with zipfile.ZipFile(inner_zip, "w") as zf:
        zf.writestr("logs/out.log", rows + b"host 192.168.1.20 ok\n")
    tar_bytes = io.BytesIO()
    with tarfile.open(fileobj=tar_bytes, mode="w:gz") as tf:
        for name, data in [("store/a.json", rows), ("store/logs.zip", inner_zip.getvalue())]:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tf.addfile(info, io.BytesIO(data))
    (folder / "data" / "dataset.tar.gz").write_bytes(tar_bytes.getvalue())

    with pytest.raises(PublishingError) as exc:
        plan(cfg, folder)
    where = sorted(i.path or "" for i in exc.value.issues if i.level == "error")
    assert where == [
        "data/big.csv:5001",
        "data/boundary.txt:1",
        "data/dataset.tar.gz!store/logs.zip!logs/out.log:5001",
    ]
    assert not [i for i in exc.value.issues if "check it yourself" in i.message]


def test_a_cut_off_archive_says_it_was_not_scanned_to_the_end(tmp_path: Path, cfg: Config) -> None:
    import gzip

    folder = make_si(tmp_path / "si")
    whole = gzip.compress(b"x,y\n" * 50_000)
    (folder / "data" / "cut.csv.gz").write_bytes(whole[: len(whole) // 2])
    p = plan(cfg, folder)
    assert [i.path for i in p.warnings if "check it yourself" in i.message] == ["data/cut.csv"]


def test_si_url_is_under_si() -> None:
    assert si.si_url("https://publications.afh.org", "linus-electronic-structure-program", 2) == (
        "https://publications.afh.org/linus-electronic-structure-program/si/v2/"
    )
