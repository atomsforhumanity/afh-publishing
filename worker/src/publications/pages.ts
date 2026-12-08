// The pages of publications.afh.org. Same look as afh.org and findings.afh.org (../html.ts):
// Source Serif 4 headings, Source Sans 3 text, Geist Mono for identifiers, paper and navy.
// Everything is rendered on the server; the only script is the list's search box and the
// citation copy buttons, and the pages work without them.

import { encodePath } from "../shared/http";
import { esc, formatBytes, page, safeHref, type Chrome } from "../shared/html";
import { KINDS } from "./catalog";
import type { Catalog, Contributor, Env, Publication, Release, SharedSI } from "./types";

export interface View {
  env: Env;
  staging: boolean;
  site: string; // this site's origin, for absolute links
}

const SITE_NAME = "AFH Publications";
const FINDINGS_URL = "https://findings.afh.org";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const longDate = (iso: string | null | undefined): string => {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};

const kindClass = (kind: string): string => `k-${kind.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-+$/, "")}`;
const stacksUrl = (v: View, slug: string, version?: number) =>
  `${v.env.STACKS_SITE}/publications/${encodeURIComponent(slug)}${version ? `/v${version}` : ""}`;
const doiUrl = (doi: string) => `https://doi.org/${doi}`;

export function personName(c: Contributor): string {
  return [c.firstName, c.lastName].filter(Boolean).join(" ").trim();
}

function byline(contributors: Contributor[], withOrcid = false): string {
  const people = contributors.filter((c) => c.inByline);
  const list = (people.length ? people : contributors).map((c) => {
    const name = esc(personName(c));
    return withOrcid && c.orcid
      ? `${name} <a class="orcid" href="https://orcid.org/${esc(c.orcid)}" title="ORCID ${esc(c.orcid)}" aria-label="ORCID of ${name}">iD</a>`
      : name;
  });
  if (list.length <= 2) return list.join(" and ");
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

const PAGE_CSS = `
[hidden]{display:none!important}
.staging-bar{background:var(--warn-bg);color:var(--warn-fg);border-bottom:1px solid var(--warn-line);font-size:.92rem}
.staging-bar .wrap{padding-top:.55rem;padding-bottom:.55rem}
.kind{display:inline-flex;align-items:center;gap:.45rem;font:600 .74rem/1.4 var(--sans);letter-spacing:.09em;text-transform:uppercase;color:var(--kc,var(--blue))}
.kind::before{content:"";width:.55rem;height:.55rem;border-radius:50%;background:currentColor;flex:none}
.k-result{--kc:#3868b8}.k-method{--kc:#496e5c}.k-dataset{--kc:#7a4fa3}.k-resource{--kc:#8a5a14}
.k-observation{--kc:#9a3f5b}.k-idea,.k-open-question,.k-perspective{--kc:#5e6d78}
.k-negative-data,.k-informative-failure{--kc:#8a2f22}
@media (prefers-color-scheme:dark){.k-result{--kc:#9fc0f0}.k-method{--kc:#a9d3bb}.k-dataset{--kc:#cfb2ec}
.k-resource{--kc:#e9c98f}.k-observation{--kc:#f0b2c4}.k-idea,.k-open-question,.k-perspective{--kc:#b4c5d5}
.k-negative-data,.k-informative-failure{--kc:#f6b9ae}}
.label-row{display:flex;flex-wrap:wrap;gap:.3rem .9rem;align-items:center;color:var(--muted);font-size:.88rem;margin-bottom:.6rem}
.si-badge{display:inline-flex;align-items:center;gap:.35rem;border-radius:3px;padding:.05rem .45rem;background:var(--green-soft);color:var(--green);
font:600 .7rem/1.6 var(--sans);letter-spacing:.07em;text-transform:uppercase;text-decoration:none}
a.si-badge:hover{color:var(--green);text-decoration:underline}

.hero{display:grid;gap:1rem;max-width:62rem}
.hero h1{max-width:20ch}
.featured{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:clamp(1.5rem,4vw,3.5rem);align-items:center;
margin:clamp(2.5rem,5vw,4rem) 0 0;padding:clamp(1.5rem,3vw,2.5rem);background:var(--bg-2);border:1px solid var(--border);border-radius:4px}
.featured h2{font-size:clamp(1.7rem,3vw,2.4rem);margin:.2rem 0 .8rem}
.featured h2 a{text-decoration:none}.featured h2 a:hover{text-decoration:underline;text-decoration-color:var(--blue-light)}
.featured .dek{color:var(--ink-2);margin:0 0 1rem;font-size:1.08rem}
.featured .byline{color:var(--ink-2);font-size:.95rem;margin:0}
.figure{display:block;margin:0;background:#fff;border:1px solid var(--border);border-radius:3px;overflow:hidden}
.figure img{display:block;width:100%;height:auto;max-height:26rem;object-fit:contain;background:#fff}
@media (max-width:820px){.featured{grid-template-columns:1fr}.featured .figure{order:-1}}

.controls{display:flex;flex-wrap:wrap;gap:.8rem 1.2rem;align-items:center;justify-content:space-between;margin:clamp(3rem,6vw,4.5rem) 0 0;
padding-bottom:1rem;border-bottom:1px solid var(--border)}
.controls h2{margin:0;font-size:clamp(1.4rem,2.2vw,1.8rem)}
.chips{display:flex;flex-wrap:wrap;gap:.45rem}
.chip{display:inline-flex;align-items:center;gap:.35rem;min-height:34px;padding:.2rem .7rem;border:1px solid var(--border-strong);border-radius:999px;
color:var(--ink-2);font-size:.9rem;font-weight:500;text-decoration:none;background:transparent}
.chip:hover{border-color:var(--blue);color:var(--heading)}
.chip[aria-current=page]{background:var(--heading);border-color:var(--heading);color:var(--bg)}
.chip .n{color:inherit;opacity:.7;font-variant-numeric:tabular-nums}
.chip.none-yet{opacity:.5;border-style:dashed}
.chip.none-yet[aria-current=page]{opacity:1}
.search{font:inherit;font-size:.95rem;min-height:38px;width:min(100%,18rem);padding:.35rem .7rem;border:1px solid var(--border-strong);border-radius:3px;
background:var(--bg-2);color:var(--ink)}

ol.pubs{list-style:none;margin:0;padding:0}
ol.pubs>li{display:grid;grid-template-columns:minmax(0,1fr) 11rem;gap:1.2rem 2rem;padding:1.8rem 0;border-bottom:1px solid var(--border)}
ol.pubs>li.noimg{grid-template-columns:minmax(0,1fr)}
.pub-title{font:450 clamp(1.3rem,2vw,1.6rem)/1.25 var(--serif);letter-spacing:-.02em;color:var(--heading);margin:0;text-wrap:balance}
.pub-title a{text-decoration:none}.pub-title a:hover{text-decoration:underline;text-decoration-color:var(--blue-light)}
.dek{color:var(--ink-2);margin:.55rem 0 .7rem;max-width:var(--prose)}
ol.pubs .dek{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.thumb{display:block;align-self:start;background:#fff;border:1px solid var(--border);border-radius:3px;overflow:hidden;aspect-ratio:4/3}
.thumb img{width:100%;height:100%;object-fit:contain;display:block}
@media (max-width:640px){ol.pubs>li{grid-template-columns:1fr}.thumb{display:none}}
.list-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.4rem 1.2rem}
.list-head a{color:var(--ink-2);font-size:.95rem}
.empty{color:var(--muted);padding:2rem 0}

.pub-head{max-width:52rem}
.pub-head h1{max-width:28ch}
.byline{color:var(--ink-2);margin:1.2rem 0 0}
.orcid{display:inline-block;margin-left:.15rem;padding:0 .22rem;border-radius:2px;background:#a6ce39;color:#fff;font:700 .62rem/1.45 var(--sans);
text-decoration:none;vertical-align:.15em}
.orcid:hover{color:#fff;background:#8db32b}
.button.primary{background:var(--heading);border-color:var(--heading);color:var(--bg)}
.button.primary:hover{background:var(--blue);border-color:var(--blue);color:#fff}
.two-col{display:grid;grid-template-columns:minmax(0,1fr) 20rem;gap:clamp(2rem,5vw,4.5rem);margin-top:clamp(2rem,4vw,3rem);align-items:start}
@media (max-width:900px){.two-col{grid-template-columns:1fr}}
.abstract p{margin:0 0 1rem;max-width:var(--prose)}
.side{border-top:2px solid var(--heading);padding-top:.6rem}
.side dl{margin:0}
.side dt{color:var(--muted);font:600 .72rem/1.5 var(--sans);letter-spacing:.08em;text-transform:uppercase;margin-top:1rem}
.side dd{margin:.15rem 0 0;font-size:.95rem;overflow-wrap:anywhere}
.topics{display:flex;flex-wrap:wrap;gap:.35rem;margin-top:.3rem}
.topics span{border:1px solid var(--border);border-radius:3px;padding:0 .4rem;font-size:.82rem;color:var(--ink-2)}
.interactive{margin:clamp(2.5rem,5vw,3.5rem) 0 0}
.interactive .frame{position:relative;width:100%;aspect-ratio:16/9;min-height:420px;border:1px solid var(--border);border-radius:4px;overflow:hidden;background:#fff}
.interactive iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.interactive figcaption{display:flex;flex-wrap:wrap;justify-content:space-between;gap:.4rem 1rem;color:var(--muted);font-size:.9rem;margin-top:.6rem}
.si-version{border:1px solid var(--border);border-radius:4px;padding:1.2rem 1.4rem;margin:1rem 0 0;background:var(--bg-2);max-width:var(--list)}
.si-version h3{margin:0 0 .3rem;font:600 1.1rem/1.3 var(--sans)}
.si-version .muted{color:var(--muted);font-size:.9rem}
.si-version ul.pages{margin:.9rem 0 0;padding:0;list-style:none}
.si-version ul.pages li{padding:.35rem 0;border-top:1px solid var(--border)}
.si-version ul.pages a{font-weight:500}
.si-version details{margin-top:.8rem}
.si-version summary{cursor:pointer;color:var(--ink-2);font-size:.92rem}
.cite pre{position:relative;margin:.6rem 0 1.2rem}
.copy{float:right;font:500 .8rem/1 var(--sans);padding:.35rem .6rem;border:1px solid var(--border-strong);border-radius:3px;background:var(--bg);color:var(--ink-2);cursor:pointer}
.copy:hover{border-color:var(--blue);color:var(--heading)}
.muted{color:var(--muted)}
`;

function chrome(v: View): Chrome {
  return {
    siteName: SITE_NAME,
    section: "Publications",
    nav: [
      { href: "/", label: "All publications" },
      { href: FINDINGS_URL, label: "Findings ↗", wide: true },
      { href: "https://www.afh.org", label: "afh.org ↗", wide: true },
    ],
    tagline: "Open research, with the data and tools to check every number.",
    footerTitle: "Publications",
    footerLinks: [
      { href: "/", label: "All publications" },
      { href: `${v.env.STACKS_SITE}/organizations/${v.env.STACKS_ORG}`, label: "On The Stacks ↗" },
      { href: "/feed.xml", label: "Atom feed" },
      { href: "/index.json", label: "index.json" },
      { href: FINDINGS_URL, label: "Findings ↗" },
    ],
    licence: "Publications on The Stacks under their stated licence · SI data CC0 unless stated · code MIT",
  };
}

const STAGING_BANNER = `<div class="staging-bar"><div class="wrap"><strong>Staging.</strong> For testing links before release: files here can change and are deleted after 30 days. Don't cite or link to this site from a released publication.</div></div>`;

function layout(v: View, opts: { title: string; body: string; description?: string; path: string; image?: string | null; script?: string }): string {
  return page(chrome(v), {
    ...opts,
    url: `${v.site}${opts.path}`,
    noindex: v.staging,
    banner: v.staging ? STAGING_BANNER : undefined,
    css: PAGE_CSS,
  });
}

/** Where SI version N of a slug is served. The bucket keeps it under `<slug>/v<N>/`, and the
 * old address of that form redirects here. */
export const siPath = (slug: string, version: number) => `/${slug}/si/v${version}/`;
const siHref = (r: Release) => siPath(r.slug, r.version);

/** A page within an SI version, with an optional #anchor: the path encoded, the anchor kept. */
function pageHref(page: string): string {
  const [path, anchor] = page.split("#", 2);
  return encodePath(path) + (anchor === undefined ? "" : `#${encodeURIComponent(anchor)}`);
}

/** Where a publication's SI starts: its own latest version, or the first page it cites in
 * an SI it shares with other publications. */
function siLink(catalog: Catalog, slug: string): string | null {
  const si = catalog.si.get(slug);
  const own = si?.releases ?? [];
  if (own.length) return siHref(own[own.length - 1]);
  const shared = si?.shared ?? [];
  if (!shared.length) return null;
  const s = shared[shared.length - 1];
  return `${siHref(s.release)}${pageHref(s.pages[0] ?? "")}`;
}

const pageTitle = (r: Release, page: string): string => {
  const path = page.split("#", 1)[0];
  const t = r.pages?.find((x) => x.path === path)?.title ?? r.files?.find((f) => f.path === path)?.title;
  // SI page titles often end with the SI's own name; keep the part before it.
  return (t ?? path).split(" · ")[0];
};

const fileCount = (r: Release) => r.file_count ?? r.files?.length ?? 0;
const totalBytes = (r: Release) => r.total_bytes ?? (r.files ?? []).reduce((n, f) => n + f.size, 0);

function startPages(r: Release): { path: string; title: string | null }[] {
  if (r.pages) return r.pages;
  return (r.files ?? [])
    .filter((f) => (/\.html?$/i.test(f.path) && !f.path.includes("/")) || f.path.endsWith("/index.html"))
    .sort((a, b) => (a.path === "index.html" ? -1 : b.path === "index.html" ? 1 : a.path.localeCompare(b.path)))
    .map((f) => ({ path: f.path, title: f.title ?? null }));
}

/** The Stacks stores figures at full size (often 4000+ px). With IMAGE_RESIZE set (and Image
 * Transformations enabled on the zone, with The Stacks' bucket as an allowed source), list
 * pages load a resized copy instead. */
export function imageSrc(v: View, url: string, width: number): string {
  return v.env.IMAGE_RESIZE ? `/cdn-cgi/image/width=${width},fit=scale-down,format=auto/${url}` : url;
}

function figureImg(v: View, p: Publication, cls: string, eager = false): string {
  if (!p.image) return "";
  const dims = p.image.width && p.image.height ? ` width="${p.image.width}" height="${p.image.height}"` : "";
  return `<a class="${cls}" href="/${esc(p.slug)}/" tabindex="-1" aria-hidden="true"><img src="${esc(imageSrc(v, p.image.publicUrl, cls === "thumb" ? 480 : 1200))}" alt=""${dims} loading="${eager ? "eager" : "lazy"}" decoding="async"></a>`;
}

function siBadge(href: string | null): string {
  return href ? `<a class="si-badge" href="${esc(href)}">Interactive SI</a>` : "";
}

// Filters the list as you type; the featured "Latest" card above it stays. The list holds
// every publication, the latest included. [hidden] is forced in PAGE_CSS, since the rows set
// display:grid.
const SEARCH_SCRIPT = `(()=>{const q=document.getElementById("q");if(!q)return;const items=[...document.querySelectorAll("[data-text]")];
const none=document.getElementById("none");q.hidden=false;q.addEventListener("input",()=>{const t=q.value.trim().toLowerCase();let shown=0;
for(const el of items){const hit=!t||el.dataset.text.includes(t);el.hidden=!hit;if(hit)shown++}none.hidden=shown>0})})();`;

export function home(catalog: Catalog, v: View, type: string | null): string {
  const pubs = catalog.publications;
  const counts = new Map<string, number>();
  for (const p of pubs) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  // Every type The Stacks supports, so readers see what's possible, plus any other type a
  // post carries; types with no posts yet are shown faded.
  const kinds = [...KINDS, ...[...counts.keys()].filter((k) => !KINDS.includes(k)).sort()];
  const active = type ? kinds.find((k) => k.toLowerCase() === type.toLowerCase()) ?? null : null;
  const shown = active ? pubs.filter((p) => p.kind === active) : pubs;
  const featured = !active ? pubs[0] : undefined;

  const chip = (label: string, href: string, n: number, current: boolean, kind?: string) =>
    `<a class="chip${kind ? ` ${kindClass(kind)}` : ""}${n === 0 ? " none-yet" : ""}" href="${href}"${current ? ' aria-current="page"' : ""}>${esc(label)} <span class="n">${n}</span></a>`;
  const chips = pubs.length
    ? `<nav class="chips" aria-label="Filter by type">${chip("All", "/", pubs.length, !active)}${kinds
        .map((k) => chip(k, `/?type=${encodeURIComponent(k.toLowerCase())}`, counts.get(k) ?? 0, active === k, k))
        .join("")}</nav>`
    : "";

  const feature = featured
    ? (() => {
        const r = siLink(catalog, featured.slug);
        return `<section class="featured" aria-label="Latest publication">
<div>
<div class="label-row"><span class="kind ${kindClass(featured.kind)}">${esc(featured.kind)}</span><span>Latest · ${esc(longDate(featured.createdAt))}</span></div>
<h2><a href="/${esc(featured.slug)}/">${esc(featured.title)}</a></h2>
${featured.subtitle ? `<p class="dek">${esc(featured.subtitle)}</p>` : ""}
<p class="byline">${byline(featured.contributors)}</p>
<div class="actions"><a class="button primary" href="${esc(stacksUrl(v, featured.slug))}">Read on The Stacks ↗</a>${
          r ? `<a class="button" href="${esc(r)}">Interactive SI →</a>` : `<a class="button" href="/${esc(featured.slug)}/">About this publication →</a>`
        }</div>
</div>
${featured.image ? figureImg(v, featured, "figure", true) : ""}
</section>`;
      })()
    : "";

  const items = shown
    .map((p) => {
      const r = siLink(catalog, p.slug);
      const text = [p.title, p.subtitle, p.kind, p.topics.join(" "), p.contributors.map(personName).join(" ")].join(" ").toLowerCase();
      return `<li class="${p.image ? "" : "noimg"}" data-text="${esc(text)}">
<div>
<div class="label-row"><span class="kind ${kindClass(p.kind)}">${esc(p.kind)}</span><span>${esc(longDate(p.createdAt))}</span>${
        p.latestVersion > 1 ? `<span>Version ${p.latestVersion}</span>` : ""
      }${siBadge(r)}</div>
<h3 class="pub-title"><a href="/${esc(p.slug)}/">${esc(p.title)}</a></h3>
${p.subtitle ? `<p class="dek">${esc(p.subtitle)}</p>` : ""}
<div class="meta"><span>${byline(p.contributors)}</span>${p.doi ? `<a class="mono" href="${esc(doiUrl(p.doi))}">doi:${esc(p.doi)}</a>` : ""}${
        p.numComments ? `<span>${p.numComments} comment${p.numComments === 1 ? "" : "s"}</span>` : ""
      }</div>
</div>
${figureImg(v, p, "thumb")}
</li>`;
    })
    .join("\n");

  const stale = catalog.stacksOk ? "" : `<p class="notice warn">The Stacks didn't answer just now, so this list may be out of date.</p>`;
  const siOnly = v.staging
    ? [...catalog.si.values()].filter((s) => s.releases.length && !pubs.some((p) => p.slug === s.slug))
    : [];
  const drafts = siOnly.length
    ? `<h2>SI without a public post yet</h2><ul>${siOnly
        .map((s) => `<li><a href="/${esc(s.slug)}/">${esc(s.slug)}</a> · ${s.releases.map((r) => `<a href="${siHref(r)}">v${r.version}</a>`).join(" ")}</li>`)
        .join("")}</ul>`
    : "";

  const body = `${stale}
<section class="hero">
<p class="eyebrow">Publications</p>
<h1>Our research, open and freely available</h1>
<p class="lede">Atoms for Humanity publishes on <a href="${esc(v.env.STACKS_SITE)}">The Stacks</a>, where every publication gets a DOI and open comments. Here, each one comes with its interactive supporting information: viewers, tables and the data behind every number.</p>
</section>
${feature}
<div class="controls"><div class="list-head"><h2>${active ? esc(`${active} publications`) : "All publications"}</h2><a href="${esc(v.env.STACKS_SITE)}/organizations/${esc(v.env.STACKS_ORG)}">Browse them on The Stacks ↗</a></div>
<input id="q" class="search" type="search" placeholder="Search titles, topics, authors" aria-label="Search publications" hidden></div>
<div style="margin-top:1rem">${chips}</div>
${items ? `<ol class="pubs">${items}</ol>` : featured ? "" : `<p class="empty">${active ? `No ${esc(active.toLowerCase())} publications yet.` : "No publications yet."}</p>`}
<p id="none" class="empty" hidden>Nothing matches that search.</p>
${drafts}`;
  return layout(v, {
    title: active ? `${active} publications · ${SITE_NAME}` : `${SITE_NAME}: open research from Atoms for Humanity`,
    description: "Atoms for Humanity's publications on The Stacks, each with its interactive supporting information.",
    path: active ? `/?type=${encodeURIComponent(active.toLowerCase())}` : "/",
    image: featured?.image?.publicUrl ?? null,
    body,
    script: SEARCH_SCRIPT,
  });
}

export function citation(p: Publication): { text: string; bibtex: string } {
  const people = p.contributors.filter((c) => c.inByline);
  const authors = people.length ? people : p.contributors;
  const year = p.createdAt.slice(0, 4);
  const textAuthors = authors.map((c) => `${c.lastName ?? ""}${c.firstName ? ` ${c.firstName.charAt(0)}` : ""}`.trim()).join(", ");
  const doi = p.doi ? ` https://doi.org/${p.doi}` : "";
  const text = `${textAuthors}. (${year}). ${p.title}. The Stacks.${doi}`;
  const key = `${(authors[0]?.lastName ?? "afh").toLowerCase().replace(/[^a-z]/g, "")}${year}${p.slug.split("-").slice(1, 3).join("")}`;
  const bib = [
    `@misc{${key},`,
    `  title = {${p.title}},`,
    `  author = {${authors.map((c) => `${c.lastName ?? ""}, ${c.firstName ?? ""}`).join(" and ")}},`,
    `  year = {${year}},`,
    `  publisher = {The Stacks},`,
    p.doi ? `  doi = {${p.doi}},` : "",
    `  url = {https://thestacks.org/publications/${p.slug}}`,
    `}`,
  ].filter(Boolean);
  return { text, bibtex: bib.join("\n") };
}

const COPY_SCRIPT = `document.querySelectorAll("button.copy").forEach(b=>{b.hidden=false;b.addEventListener("click",async()=>{
const t=document.getElementById(b.dataset.for).innerText;try{await navigator.clipboard.writeText(t);b.textContent="Copied"}catch{b.textContent="Select and copy"}
setTimeout(()=>b.textContent="Copy",1800)})});`;

function siSection(slug: string, releases: Release[], shared: SharedSI[], pub: Publication | null, catalog: Catalog, v: View): string {
  const titleOf = (sl: string) => catalog.publications.find((p) => p.slug === sl)?.title ?? sl;
  const sharedBlocks = [...shared].reverse().map(({ release: r, pages }) => {
    const items = (pages.length ? pages : [r.entry ?? ""])
      .map((page) => `<li><a href="${siHref(r)}${esc(pageHref(page))}">${esc(page ? pageTitle(r, page) : "Contents")}</a> <span class="muted mono">${esc(page || "index.html")}</span></li>`)
      .join("");
    const others = (r.covers ?? []).filter((c) => c.slug !== slug).map((c) => c.slug);
    return `<div class="si-version">
<h3><a href="${siHref(r)}">Shared SI, version ${r.version}</a></h3>
<p class="muted">This publication shares its supporting information with ${others.length + 1} other publication${others.length ? "s" : ""} from the same work. It is hosted with <a href="/${esc(r.slug)}/">${esc(titleOf(r.slug))}</a>. The parts this publication cites:</p>
<ul class="pages">${items}</ul>
<p class="muted" style="margin:.8rem 0 0"><a href="${siHref(r)}">The whole SI</a> · ${fileCount(r).toLocaleString("en-US")} files, ${esc(formatBytes(totalBytes(r)))} · released ${esc(longDate(r.released))}</p>
</div>`;
  });
  if (!releases.length && !sharedBlocks.length) {
    return `<h2 id="si">Supporting information</h2><p class="muted">No supporting information has been released here for this publication yet.</p>`;
  }
  const versions = [...releases].reverse().map((r) => {
    const sv = pub?.versions.find((x) => x.versionNumber === r.version);
    const pages = startPages(r);
    const listed = pages.length
      ? `<ul class="pages">${pages
          .map((f) => `<li><a href="${siHref(r)}${esc(encodePath(f.path))}">${esc(f.title ? f.title.split(" · ")[0] : f.path)}</a> <span class="muted mono">${esc(f.path)}</span></li>`)
          .join("")}</ul>`
      : "";
    const doiNote = (x?: { doi: string | null }) => (x?.doi ? ` (<a class="mono" href="${esc(doiUrl(x.doi))}">doi:${esc(x.doi)}</a>)` : "");
    // What the post links to wins over the numbering convention (SI vN with post vN).
    const linked = (pub?.siLinks ?? []).filter((l) => l.slug === r.slug).map((l) => l.version);
    const current = pub?.versions.find((x) => x.versionNumber === pub.latestVersion);
    const goes = pub && linked.includes(r.version)
      ? `Linked from version ${pub.latestVersion} of the publication${doiNote(current)}.`
      : pub && linked.length && (!sv || sv.versionNumber === pub.latestVersion)
        ? `Not linked from the publication, which links to SI version ${Math.max(...linked)}.`
        : sv
          ? `Goes with version ${r.version} of the publication${doiNote(sv)}.`
          : pub?.detailsKnown
        ? `For version ${r.version} of the publication, not yet released on The Stacks.`
        : `For version ${r.version} of the publication.`;
    const covers = (r.covers ?? []).length
      ? `<p class="muted">Also the SI of: ${(r.covers ?? []).map((c) => `<a href="/${esc(c.slug)}/">${esc(titleOf(c.slug))}</a>`).join(" · ")}.</p>`
      : "";
    const n = fileCount(r);
    const fileList = r.files
      ? `<details><summary>All files and checksums</summary><div class="table-wrap"><table><thead><tr><th>File</th><th>Size</th><th>SHA-256</th></tr></thead><tbody>${r.files
          .map((f) => `<tr><td><a href="${siHref(r)}${esc(encodePath(f.path))}">${esc(f.path)}</a></td><td>${esc(formatBytes(f.size))}</td><td class="mono">${esc(f.sha256.slice(0, 12))}…</td></tr>`)
          .join("")}</tbody></table></div>
<p class="muted">Full list with checksums: <a href="${siHref(r)}_release.json">_release.json</a></p></details>`
      : `<p class="muted">Every file with its size and SHA-256: <a href="${siHref(r)}${esc(r.files_list ?? "_files.jsonl.gz")}">${esc(r.files_list ?? "_files.jsonl.gz")}</a> (one JSON line per file).</p>`;
    return `<div class="si-version">
<h3><a href="${siHref(r)}">SI version ${r.version}</a></h3>
<p class="muted">Released ${esc(longDate(r.released))} · ${n.toLocaleString("en-US")} file${n === 1 ? "" : "s"}, ${esc(formatBytes(totalBytes(r)))}. ${goes} Files in a released version never change.</p>
${covers}
${listed}
${fileList}
</div>`;
  });
  return `<h2 id="si">Supporting information</h2>
<p class="prose">Interactive figures, tables and data for this publication, hosted by Atoms for Humanity. ${
    v.staging ? "Once released on the live site, each version's address stays the same for good" : "Each version's address stays the same for good"
  }.</p>
${versions.join("\n")}
${sharedBlocks.join("\n")}`;
}

export function publication(pub: Publication | null, slug: string, releases: Release[], shared: SharedSI[], catalog: Catalog, v: View): string {
  const latest = siLink(catalog, slug) ?? (releases.length ? siHref(releases[releases.length - 1]) : null);
  const feature = [...releases].reverse().find((r) => r.feature);
  const featureBlock = feature?.feature
    ? (() => {
        const title = pageTitle(feature, feature.feature);
        const src = `${siHref(feature)}${encodePath(feature.feature)}`;
        return `<figure class="interactive">
<div class="frame"><iframe src="${esc(src)}" title="${esc(title)}" loading="lazy" allowfullscreen></iframe></div>
<figcaption><span>Interactive figure from SI version ${feature.version}: ${esc(title)}</span><a href="${esc(src)}">Open full screen ↗</a></figcaption>
</figure>`;
      })()
    : "";

  if (!pub) {
    const body = `<a class="back" href="/">← All publications</a>
<div class="pub-head"><p class="eyebrow">Supporting information</p><h1 class="long mono">${esc(slug)}</h1>
<p class="lede">${v.staging ? "This SI has no public post on The Stacks yet. When the post is published under this slug, its details appear here." : "This publication isn't public on The Stacks yet."}</p></div>
${featureBlock}
${siSection(slug, releases, shared, null, catalog, v)}`;
    return layout(v, { title: `${slug} · ${SITE_NAME}`, path: `/${slug}/`, body });
  }

  const cite = citation(pub);
  const abstract = (pub.abstract ?? "")
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${esc(para)}</p>`)
    .join("");
  const versionsList = pub.versions.length
    ? pub.versions
        .map((x) => `<div><a href="${esc(stacksUrl(v, pub.slug, x.versionNumber))}">Version ${x.versionNumber}</a> · ${esc(longDate(x.createdAt))}${x.versionDesc ? ` · ${esc(x.versionDesc)}` : ""}</div>`)
        .join("")
    : `<div>Version ${pub.latestVersion}</div>`;
  const assets = pub.linkedAssets.length
    ? `<dt>Linked on The Stacks</dt><dd>${pub.linkedAssets
        .map((a) => `<div><a href="${esc(safeHref(a.url))}">${esc(a.name || a.type || a.url)}</a>${a.type ? ` <span class="muted">(${esc(a.type)})</span>` : ""}</div>`)
        .join("")}</dd>`
    : "";

  const body = `<a class="back" href="/">← All publications</a>
<div class="pub-head">
<div class="label-row"><span class="kind ${kindClass(pub.kind)}">${esc(pub.kind)}</span><span>${esc(longDate(pub.createdAt))}</span>${
    pub.latestVersion > 1 ? `<span>Version ${pub.latestVersion}</span>` : ""
  }</div>
<h1 class="long">${esc(pub.title)}</h1>
${pub.subtitle ? `<p class="lede">${esc(pub.subtitle)}</p>` : ""}
<p class="byline">${byline(pub.contributors, true)} · Atoms for Humanity</p>
<div class="actions"><a class="button primary" href="${esc(stacksUrl(v, pub.slug))}">Read on The Stacks ↗</a>${
    latest ? `<a class="button" href="${esc(latest)}">Interactive SI →</a>` : ""
  }<a href="#cite">Cite</a>${pub.numComments ? `<a href="${esc(stacksUrl(v, pub.slug))}#comments">${pub.numComments} comment${pub.numComments === 1 ? "" : "s"}</a>` : ""}</div>
</div>
${featureBlock}
<div class="two-col">
<div>
<h2 style="margin-top:0">Abstract</h2>
<div class="abstract">${abstract || `<p class="muted">See the publication on The Stacks.</p>`}</div>
${siSection(pub.slug, releases, shared, pub, catalog, v)}
<section class="cite" id="cite"><h2>Cite</h2>
<button class="copy" data-for="cite-text" hidden>Copy</button><pre id="cite-text">${esc(cite.text)}</pre>
<button class="copy" data-for="cite-bib" hidden>Copy</button><pre id="cite-bib">${esc(cite.bibtex)}</pre></section>
</div>
<aside class="side" aria-label="About this publication"><dl>
${pub.doi ? `<dt>DOI</dt><dd><a class="mono" href="${esc(doiUrl(pub.doi))}">${esc(pub.doi)}</a></dd>` : ""}
<dt>Versions on The Stacks</dt><dd>${versionsList}</dd>
${pub.license ? `<dt>Licence</dt><dd>${esc(pub.license)}</dd>` : ""}
${pub.topics.length ? `<dt>Topics</dt><dd class="topics">${pub.topics.map((t) => `<span>${esc(t)}</span>`).join("")}</dd>` : ""}
${assets}
<dt>Comments</dt><dd><a href="${esc(stacksUrl(v, pub.slug))}">Discuss on The Stacks ↗</a></dd>
</dl></aside>
</div>`;
  return layout(v, {
    title: `${pub.title} · ${SITE_NAME}`,
    description: pub.subtitle ?? pub.abstract ?? undefined,
    path: `/${pub.slug}/`,
    image: pub.image?.publicUrl ?? null,
    body,
    script: COPY_SCRIPT,
  });
}

export interface ListEntry {
  name: string;
  size: number | null;
  isDir: boolean;
  title?: string;
}

export function listing(release: Release, dir: string, entries: ListEntry[], pub: Publication | null, v: View, truncated = false): string {
  const prefix = dir ? `${dir}/` : "";
  const base = `${siHref(release)}${prefix}`;
  const rows = [...entries]
    .sort((x, y) => Number(y.isDir) - Number(x.isDir) || x.name.localeCompare(y.name))
    .map(
      (e) =>
        `<tr><td><a href="${esc(base + encodeURIComponent(e.name))}${e.isDir ? "/" : ""}">${esc(e.name)}${e.isDir ? "/" : ""}</a>${e.title ? ` <span class="muted">${esc(e.title)}</span>` : ""}</td><td>${e.size === null ? "" : esc(formatBytes(e.size))}</td></tr>`,
    )
    .join("");
  const title = pub?.title ?? release.slug;
  const body = `<a class="back" href="/${esc(release.slug)}/">← ${esc(title)}</a>
<p class="eyebrow">Supporting information · version ${release.version}</p>
<h1 class="long mono">/${esc(prefix || "")}</h1>
<div class="table-wrap" style="margin-top:2rem"><table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody>${rows}</tbody></table></div>
${truncated ? `<p class="muted">Showing the first 1,000 entries. Every file is listed in <a href="${esc(siHref(release))}${esc(release.files_list ?? "_files.jsonl.gz")}">${esc(release.files_list ?? "_files.jsonl.gz")}</a>.</p>` : ""}`;
  return layout(v, { title: `${title}: SI v${release.version} · ${SITE_NAME}`, path: base, body });
}

export function notFound(v: View): string {
  return layout(v, {
    title: `Not found · ${SITE_NAME}`,
    path: "/",
    body: `<p class="eyebrow">404</p><h1>Nothing here</h1><p class="lede">This address isn't a publication or a released version of its supporting information. <a href="/">See all publications</a>.</p>`,
  });
}

export function catalogJson(catalog: Catalog, v: View): unknown {
  const si = (slug: string) =>
    (catalog.si.get(slug)?.releases ?? []).map((r) => ({
      version: r.version,
      url: `${v.site}${siHref(r)}`,
      released: r.released,
      feature: r.feature ? `${v.site}${siHref(r)}${encodePath(r.feature)}` : null,
      files: fileCount(r),
      bytes: totalBytes(r),
    }));
  const shared = (slug: string) =>
    (catalog.si.get(slug)?.shared ?? []).map(({ release: r, pages }) => ({
      hosted_by: r.slug,
      version: r.version,
      url: `${v.site}${siHref(r)}`,
      pages: pages.map((page) => `${v.site}${siHref(r)}${pageHref(page)}`),
    }));
  return {
    schema: "afh-publications-index/1",
    site: v.site,
    stacks_ok: catalog.stacksOk,
    publications: catalog.publications.map((p) => ({
      slug: p.slug,
      title: p.title,
      subtitle: p.subtitle,
      kind: p.kind,
      topics: p.topics,
      authors: p.contributors.filter((c) => c.inByline).map(personName),
      published: p.createdAt,
      latest_version: p.latestVersion,
      doi: p.doi,
      stacks_url: stacksUrl(v, p.slug),
      page: `${v.site}/${p.slug}/`,
      si: si(p.slug),
      shared_si: shared(p.slug),
    })),
  };
}

const xmlEsc = (s: string) => esc(s);

export function feed(catalog: Catalog, v: View): string {
  const updated = catalog.publications[0]?.createdAt ?? new Date(catalog.builtAt).toISOString();
  const entries = catalog.publications
    .slice(0, 50)
    .map(
      (p) => `<entry>
<title>${xmlEsc(p.title)}</title>
<link href="${xmlEsc(`${v.site}/${p.slug}/`)}"/>
<link rel="related" href="${xmlEsc(stacksUrl(v, p.slug))}"/>
<id>${xmlEsc(p.doi ? doiUrl(p.doi) : `${v.site}/${p.slug}/`)}</id>
<published>${xmlEsc(p.createdAt)}</published>
<updated>${xmlEsc(p.versions.length ? p.versions[p.versions.length - 1].createdAt : p.createdAt)}</updated>
${p.contributors.filter((c) => c.inByline).map((c) => `<author><name>${xmlEsc(personName(c))}</name></author>`).join("")}
<category term="${xmlEsc(p.kind)}"/>
<summary>${xmlEsc(p.subtitle ?? "")}</summary>
</entry>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>${SITE_NAME}</title>
<link href="${xmlEsc(v.site)}/"/>
<link rel="self" href="${xmlEsc(v.site)}/feed.xml"/>
<id>${xmlEsc(v.site)}/</id>
<updated>${xmlEsc(updated)}</updated>
${entries}
</feed>
`;
}

export function sitemap(catalog: Catalog, v: View): string {
  const urls = [`${v.site}/`, ...catalog.publications.map((p) => `${v.site}/${p.slug}/`)];
  return `<?xml version="1.0" encoding="utf-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `<url><loc>${xmlEsc(u)}</loc></url>`).join("\n")}
</urlset>
`;
}
