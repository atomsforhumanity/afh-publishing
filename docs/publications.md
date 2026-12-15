# publications.afh.org

**https://publications.afh.org** shows every Atoms for Humanity publication on
[The Stacks](https://thestacks.org/organizations/atoms-for-humanity), and hosts each one's
supporting information (SI): interactive figures, tables and downloads.

- **The list comes from The Stacks.** The site reads The Stacks' public API
  (`GET /orgs/atoms-for-humanity/publications`), so a post appears here a few minutes after it
  is published there. Nothing has to be registered.
- **The SI is ours.** You release it with `afh-publish si push`, as a folder of static files.
- **The publication's slug on The Stacks joins the two.** SI for
  `https://thestacks.org/publications/<slug>` lives at `https://publications.afh.org/<slug>/si/`.

| Address | What |
|---|---|
| `/` | Every publication, newest first, with a type filter, search and the latest one featured |
| `/<slug>/` | One publication: title, summary, authors, DOI, versions, licence, citation, its SI, and a featured interactive figure |
| `/<slug>/si/v<N>/...` | SI version N, served exactly as you uploaded it |
| `/<slug>/si/v<N>/_release.json` | That version's file list with SHA-256 checksums |
| `/<slug>/v<N>/...` | The old form of the SI address, which released posts print: a permanent redirect to `/<slug>/si/v<N>/...` |
| `/index.json`, `/feed.xml`, `/sitemap.xml` | The catalog for machines, an Atom feed and a sitemap |

**Staging:** https://publications-staging.afh.org works the same way, from its own bucket. Use
it to test links from a Stacks draft before release.
- Versions on staging can be replaced.
- Every file is deleted 30 days after upload.
- Pages carry a "Staging" banner and aren't indexed by search engines.
- Never link to staging from a released Stacks version.

## Versions

SI versions are numbered on their own. Usually SI version N goes with version N of the
publication, but what counts is what the post links to: the publication's page here labels
each SI version by the links in the post's latest version. A released Stacks version can't
change, so neither can the SI it links to:
- **A released live version is permanent.** `si push` refuses to change it, and the site serves
  its files with long-lived caching.
- **Corrections go in a new version.** Push them as `v<N+1>`, and link the new SI version from
  the publication's next Stacks version.
- **No new SI for a Stacks version means no new folder.** That version keeps linking to the
  last SI folder that applies, e.g. `/<slug>/si/v1/`.
- **Link with the `/si/` form:** `https://publications.afh.org/<slug>/si/v<N>/<page>`. The site
  keeps `/<slug>/v<N>/...` working as a redirect forever, because the posts released before
  2026-12-08 print it.

## Data releases

Raw data that a post's numbers come from (run records, logs, outputs) is published, not kept
privately: release it once, usually as archives, under its own slug (a Dataset post on The
Stacks, or the post's own slug), and link to it from the posts and from later SI versions
instead of copying it into each. Scripts in the publications repository read it from its
published address. Copy what you need from the job-runner bucket into the release explicitly:
that bucket deletes runs that aren't needed later.

## Releasing SI

Setup (once): install the tool and ask Colton for the publications upload token. Put the token
in `~/.config/afh-publishing/config.toml` beside any findings settings, and `chmod 600` the file:

```toml
publisher = "Your Name"
account_id = "0175d48560ecd66a34ecc4fadead4d71"
publications_access_key_id = "<r2 access key id>"
publications_secret_access_key = "<r2 secret access key>"
```

```bash
uv tool install git+https://github.com/atomsforhumanity/afh-publishing
```

Then, for a folder `si/` and the post `https://thestacks.org/publications/result-claisen-chair-boat`:

```bash
afh-publish si push si/ --slug result-claisen-chair-boat --version 1 --staging --dry-run
afh-publish si push si/ --slug result-claisen-chair-boat --version 1 --staging --feature figure-tour.html
afh-publish si push si/ --slug result-claisen-chair-boat --version 1 --staging --replace   # iterate
afh-publish si push si/ --slug result-claisen-chair-boat --version 1 --feature figure-tour.html  # release
afh-publish si list
afh-publish si verify result-claisen-chair-boat 1
afh-publish si promote result-claisen-chair-boat 1   # copy the checked staging version to live
```

**Releasing what you checked:** `si promote` copies a version from staging to the live site
exactly as it is there, server-side, so nothing is uploaded twice. Prefer it to a second
`si push` without `--staging`, above all for big SI.

What `si push` does:
- It takes every file in the folder. It skips hidden files (`.DS_Store`, `.git/`) and refuses
  symbolic links, names containing `? # % \ " < >`, and the names the tool writes
  (`_release.json`, `_files.jsonl.gz`, `_claim.json`).
- A **qcstore export** (the output of `qcstore export`, e.g. a dataset's `store/`) goes up
  exactly as written: its `.listing` files are kept and its `%XX` file names are allowed,
  because `Store("https://publications.afh.org/<slug>/si/v<N>/store/")` reads them. The tool
  knows an export by qcstore's `manifest.json` with a `.listing` beside it.
- It runs the privacy scan on every file, and inside archives and compressed files, however
  big (they are read as streams), and blocks:
  - home paths;
  - machine paths (`/nvme1/...`, `/srv/...`, `/scratch/...`, `/mnt/...`, `/tmp/...`);
  - private IP addresses;
  - tailnet and internal host names;
  - credentials.

  If a flagged string is fine to publish, pass it with `--allow '<text>'`.
- It sets each file's content type, with `charset=utf-8` for text formats (HTML, CSS, JS, JSON,
  CSV, BibTeX, SVG, chemistry files).
- It records the `<title>` of each HTML page. The publication's page lists the SI's pages by
  these titles, so give every page a real `<title>`.
- On the live site it first claims the version (`_claim.json`), so two pushes of one version
  can't mix their files. It uploads the files, then seals the version by writing
  `_release.json` last. Until then, the site serves nothing from that version.
- If a live push is interrupted, its claim stays. Run the same command with `--resume` to take
  it over and finish, once you're sure the other run has stopped. On staging, just run it again
  (with `--replace` if it was sealed).
- On the live site it asks for confirmation; `--yes` skips the prompt. `--dry-run` lists what
  would be uploaded.

`--feature PAGE` names one HTML page, such as an interactive figure, that the publication's page
on this site shows live in a 16:9 frame.

**One SI for several publications.** When one piece of work is split into several posts on The
Stacks, release its SI once, under one post's slug, and name the others with
`--also-for SLUG[=PAGE]`. Repeat the option for each page a post cites; a page can carry an
anchor. Each of those posts' pages on this site then links to the shared SI, starting at
the pages it cites:

```bash
afh-publish si push si/ --slug method-reaction-channel-sampling --version 1 --staging \
  --also-for result-claisen-chair-boat=s/claisen.html \
  --also-for result-dft-transfer=s/dft-50.html --also-for result-dft-transfer=dft/index.html
```

**Big SI.** Versions of more than 2,000 files keep their file list, with checksums, in
`_files.jsonl.gz` instead of `_release.json`, and the site serves every object under the
sealed version. The scan, the checksums and the upload run in parallel (`--workers`, default
32). `si verify` then checks every file's size, and `--full` hashes them all.

## Writing SI pages

- **An `index.html` in every version.** Without one, the version's address shows a bare file
  list. Use it to list the SI's pages and downloads, each with a line on what it holds.
- **Self-contained.** Inline or bundle scripts, styles, fonts and data. Load nothing from CDNs,
  so the page still works when downloaded or archived.
- **Relative links within the version** (`data/barriers.csv`, `figure-tour.html`). Link to other
  versions or publications with absolute paths (`/<slug>/si/v1/...`), never `../`.
- **Framing is allowed.** The site sends no `X-Frame-Options` or CSP `frame-ancestors`, so The
  Stacks and other pages can embed any SI page.
  - For an interactive figure inside the post itself, prefer a `:::{iframe}` with a local file,
    which raven uploads to The Stacks. That copy is versioned with the post.
  - Put the same file in the SI too.
  - The Stacks' PDF export screenshots each iframe as it first loads, so make the first view a
    good static figure.
- **A footer on each page** with its title and version, the licence (CC0 for AFH's data unless
  stated), and links to the post on The Stacks and to `https://publications.afh.org/<slug>/`.
- **Provenance in each page**, for example a `<script type="application/json" id="provenance">`
  block with:
  - the generating script, pinned to a pushed GitHub commit;
  - the data source (qcstore keys or dataset version);
  - program versions;
  - the build date.
- **Licence notices** of any inlined libraries (for example 3Dmol.js, BSD-3-Clause).
- **Tables as `.csv`**, or `.csv.zip` when large. Not `.csv.gz`: macOS misreads it.

## Moving SI here from another address

Released Stacks versions can't change, so their links to an old SI address stay. Redirect that
address to the release here, path for path:
1. Release the SI here, and check it.
2. In `worker/wrangler.publications.jsonc`, route the old prefix to the Worker (e.g.
   `{ "pattern": "public.afh.org/mepd-channels*", "zone_name": "afh.org" }`).
3. Add a `REDIRECTS` entry: `from` (host and path), `to` (the version's address), and
   `except` for paths that stay behind.
4. Deploy. Query strings carry over, and browsers keep `#` anchors.

Anything the rule doesn't cover goes on to the old origin untouched. Jan's reaction-channel SI
(public.afh.org/mepd-channels/ → /method-reaction-channel-sampling/si/v1/) is the first such
redirect.

## For admins

Live and staging are served by one Worker, `afh-publications`, configured in
`worker/wrangler.publications.jsonc`. It reads two private R2 buckets:
- `afh-publications` for the live site;
- `afh-publications-staging`, whose lifecycle rule deletes objects after 30 days.

In both buckets a version's objects sit under `<slug>/v<N>/`; the Worker serves them at
`/<slug>/si/v<N>/`.

Set up once, with a Cloudflare API token that can edit Workers, R2, Workers Routes and DNS on
afh.org, exported as `CLOUDFLARE_API_TOKEN`:

```bash
cd worker && npm ci
npx wrangler r2 bucket create afh-publications
npx wrangler r2 bucket create afh-publications-staging
npx wrangler r2 bucket lifecycle add afh-publications-staging expire-30d --expire-days 30 --force
npm run deploy:publications   # creates both custom domains and their DNS records
```

Then create the upload token in the dashboard: R2 → Manage API tokens → *Object Read & Write*,
limited to the two publications buckets.

Notes:
- **Local development:** `npm run dev:publications`. For local data, put files with
  `npx wrangler r2 object put afh-publications/<key> --local -c wrangler.publications.jsonc`.
  With `--remote` it reads the real buckets, which is safe because the Worker only reads.
- **Tests:** `npm test` runs the findings and publications tests.
- **Figure size:** The Stacks stores figures at full size, often 4000+ px wide. To serve resized
  copies:
  1. Turn on Image Transformations for afh.org.
  2. Allow `thestacks-01.s3.amazonaws.com` as a source.
  3. Set `IMAGE_RESIZE` to `"1"`.
- **Emergency removal:** a live version can only be taken down by hand, by deleting its
  `_release.json` in the bucket and purging the cache. Its address then returns 404.

## Checking a post before it goes out

A post's sources live in the private repository
[atomsforhumanity/publications](https://github.com/atomsforhumanity/publications), one folder
per post (`posts/<slug>/`, with a `publication.yaml`; its README has the layout).

```
afh-publish post check posts/<slug>   # before every `raven pubs push` and every release
afh-publish post tag posts/<slug>     # after Colton releases a version on The Stacks
```

`post check` fails when:
- an SI or data link points to a version that is only on staging, or isn't released at all;
- a link goes to publications-staging.afh.org or to the drafts on public.afh.org;
- The Stacks' latest version differs from the commit tagged for it: something was changed in
  the web editor (text, title, abstract or tags) that the next push would drop. Until a post's
  first tag exists, a difference is only a warning, because it can't tell edits made here
  from edits made there;
- the folder, or a folder it names under `shared:` (code it builds with, kept in another
  post's folder), has uncommitted changes or unpushed commits.

`post tag` checks that The Stacks has exactly the text here (figure paths aside: The Stacks
keeps its own copies) and tags the commit `<slug>/v<N>`, so "what exactly was published" is
one commit, and pushes the tag.

