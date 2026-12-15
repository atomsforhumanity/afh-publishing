from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest

from afh_publishing import post
from afh_publishing.errors import PublishingError

SLUG = "result-claisen-chair-boat"
SI = f"https://publications.afh.org/{SLUG}/si/v1/"
FIGURE_URL = "https://thestacks-01.s3.amazonaws.com/publications/X/media_abc.png"

MYST = f"""---
title: "Chair and boat"
subtitle: "Two transition states"
abstract: |
  We compare them.
keywords: [Result, Feedback wanted, chemistry]
---
## Results

The barriers are in [the SI]({SI}barriers.html).

:::{{figure}} figures/fig.png
:label: fig

**Barriers.**
:::
"""


class FakeHttp(post.Http):
    def __init__(self, live: set[str] | None = None, staged: set[str] | None = None) -> None:
        super().__init__("https://api.example")
        self.live = live if live is not None else {f"{SI}barriers.html"}
        self.staged = staged or set()
        self.rec: dict[str, Any] | None = None

    def status(self, url: str) -> int:
        return 200 if url in self.live or url in self.staged else 404

    def record(self, slug: str) -> dict[str, Any] | None:
        return self.rec


def stacks_record(text: str, version: int = 1) -> dict[str, Any]:
    meta, body = post.split(text)
    return {
        "state": "PUBLISHED",
        "versionNumber": version,
        "versionDoi": f"10.82153/abcd-1234.{version}",
        "title": meta["title"],
        "subtitle": meta["subtitle"],
        "abstract": meta["abstract"],
        "tags": ["Result", "chemistry", "Feedback wanted"],  # the order The Stacks keeps
        "body": body.replace("figures/fig.png", FIGURE_URL),
    }


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-c", "user.name=T", "-c", "user.email=t@example.org", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    ).stdout


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    remote = tmp_path / "remote.git"
    git(tmp_path, "init", "-q", "--bare", "-b", "main", str(remote))
    repo = tmp_path / "publications"
    git(tmp_path, "clone", "-q", str(remote), str(repo))
    git(repo, "config", "user.name", "T")  # `post tag` makes an annotated tag
    git(repo, "config", "user.email", "t@example.org")
    d = repo / "posts" / SLUG
    (d / "myst" / "figures").mkdir(parents=True)
    (d / "myst" / "paper.md").write_text(MYST)
    (d / "myst" / "figures" / "fig.png").write_bytes(b"\x89PNG")
    (d / "publication.yaml").write_text(f"slug: {SLUG}\ntype: Result\n")
    commit_and_push(repo, "post")
    return d


def commit_and_push(repo: Path, message: str) -> None:
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", message)
    git(repo, "push", "-q", "-u", "origin", "HEAD:main")


def messages(report: post.Report, level: str) -> list[str]:
    return [i.message for i in report.issues if i.level == level]


def test_a_committed_post_with_live_si_and_no_release_passes(folder: Path) -> None:
    report = post.check(folder, FakeHttp())
    assert report.issues == []


def test_si_that_is_only_staged_or_missing_blocks(folder: Path) -> None:
    http = FakeHttp(
        live=set(), staged={f"https://publications-staging.afh.org/{SLUG}/si/v1/barriers.html"}
    )
    assert messages(post.check(folder, http), "error") == [
        f"{SLUG} SI v1 is only on staging: promote it first"
    ]
    assert messages(post.check(folder, FakeHttp(live=set())), "error") == [
        "not on the live site (404)"
    ]


def test_staging_draft_and_old_form_links(folder: Path) -> None:
    text = (folder / "myst" / "paper.md").read_text() + (
        f"\nSee https://publications-staging.afh.org/{SLUG}/si/v1/a.html,"
        " https://public.afh.org/mepd-channels/x.html"
        f" and https://publications.afh.org/{SLUG}/v1/barriers.html.\n"
    )
    (folder / "myst" / "paper.md").write_text(text)
    commit_and_push(folder.parent.parent, "links")
    report = post.check(folder, FakeHttp())
    assert messages(report, "error") == [
        "https://public.afh.org/mepd-channels/x.html is a draft that keeps changing: link released SI",
        f"links staging: use https://publications.afh.org/{SLUG}/si/v1/a.html",
    ]
    assert messages(report, "warning") == [
        f"old address form (it redirects): write {SI}barriers.html"
    ]


def test_uncommitted_and_unpushed_sources_block(folder: Path) -> None:
    (folder / "myst" / "paper.md").write_text(MYST + "\nMore.\n")
    assert any("uncommitted" in m for m in messages(post.check(folder, FakeHttp()), "error"))
    git(folder, "commit", "-q", "-am", "more")
    assert any("not pushed" in m for m in messages(post.check(folder, FakeHttp()), "error"))


def test_tag_after_release_then_web_editor_edits_are_caught(folder: Path) -> None:
    http = FakeHttp()
    http.rec = stacks_record(MYST)
    # Released, not yet tagged: the same text (figure paths aside) passes.
    assert post.check(folder, http).issues == []
    pushed: list[str] = []
    assert post.tag(folder, http, push=lambda _d, name: pushed.append(name)) == f"{SLUG}/v1"
    assert pushed == [f"{SLUG}/v1"]
    assert "version 1 on The Stacks 10.82153/abcd-1234.1" in git(folder, "tag", "-n")

    # Work on version 2 here is fine: the comparison is with what was tagged.
    (folder / "myst" / "paper.md").write_text(MYST.replace("We compare them.", "We compare."))
    commit_and_push(folder.parent.parent, "v2 draft")
    assert post.check(folder, http).issues == []

    # An edit made in the web editor after the release is not: the next push would drop it.
    http.rec["body"] = http.rec["body"].replace("## Results", "## Results and limits")
    http.rec["tags"] = ["Result", "chemistry", "Feedback wanted", "Claisen"]
    report = post.check(folder, http)
    assert [i.code for i in report.issues] == ["stacks"]
    assert report.issues[0].level == "error"
    assert "-## Results" in report.differences and "+## Results and limits" in report.differences
    assert any(line.startswith("keywords:") for line in report.differences)


def test_without_a_tag_differences_only_warn(folder: Path) -> None:
    http = FakeHttp()
    http.rec = stacks_record(MYST.replace("We compare them.", "We compared them."))
    report = post.check(folder, http)
    assert [i.level for i in report.issues] == ["warning"]
    assert report.differences == ["abstract differs"]


def test_tag_refuses_a_text_the_stacks_does_not_have(folder: Path) -> None:
    http = FakeHttp()
    http.rec = stacks_record(MYST.replace("## Results", "## Findings"))
    with pytest.raises(PublishingError, match="isn't the text here"):
        post.tag(folder, http, push=lambda _d, _n: None)
    http.rec = None
    with pytest.raises(PublishingError, match="isn't released"):
        post.tag(folder, http, push=lambda _d, _n: None)


def test_publication_yaml_is_checked(folder: Path) -> None:
    (folder / "publication.yaml").write_text("slug: Not A Slug\n")
    with pytest.raises(PublishingError, match="is not a Stacks slug"):
        post.load(folder)
    (folder / "publication.yaml").write_text(f"slug: {SLUG}\nmyst: nope.md\n")
    with pytest.raises(PublishingError, match="does not exist"):
        post.load(folder)
    with pytest.raises(PublishingError, match=r"no publication\.yaml"):
        post.load(folder / "myst")


def test_shared_folders_must_be_committed_too(folder: Path) -> None:
    other = folder.parent / "flagship"
    (other / "scripts").mkdir(parents=True)
    (other / "scripts" / "to_myst.py").write_text("print('hi')\n")
    commit_and_push(folder.parent.parent, "flagship code")
    (folder / "publication.yaml").write_text(f"slug: {SLUG}\nshared: [../flagship]\n")
    commit_and_push(folder.parent.parent, "shared")
    assert post.check(folder, FakeHttp()).issues == []
    (other / "scripts" / "to_myst.py").write_text("print('changed')\n")
    assert any("uncommitted" in m for m in messages(post.check(folder, FakeHttp()), "error"))
    (folder / "publication.yaml").write_text(f"slug: {SLUG}\nshared: [../nope]\n")
    with pytest.raises(PublishingError, match="is not a folder"):
        post.load(folder)
