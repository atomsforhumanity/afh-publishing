// The catalog: AFH's publications from The Stacks' public API, joined by slug to the SI
// released in this site's bucket. Rebuilt at most every few minutes per isolate; when The
// Stacks doesn't answer, the last good list is kept.

import type { SiteName, Catalog, Contributor, Env, LinkedAsset, MediaAsset, Publication, Release, SI, StacksVersion } from "./types";

const TTL_MS = 5 * 60_000;
const SI_TTL_MS = 30_000;
const MAX_DETAILS = 40; // publications whose full record is fetched per rebuild (subrequest budget)
const MAX_UNLISTED = 20; // SI slugs outside the org listing looked up per rebuild

// The Stacks' publication types, in the order its docs list them
// (docs.thestacks.org, "Publication types"). Authors tag each post with its type.
export const KINDS = [
  "Idea",
  "Open question",
  "Observation",
  "Method",
  "Result",
  "Dataset",
  "Resource",
  "Informative failure",
  "Perspective",
];

// Tags (lowercase) and slug prefixes that name each type. "Negative data" and "Informative
// failure" are two tags for one type.
const KIND_BY_TAG = new Map<string, string>([
  ...KINDS.map((k): [string, string] => [k.toLowerCase(), k]),
  ["negative data", "Informative failure"],
  ["negative data / informative failure", "Informative failure"],
]);
const KIND_BY_SLUG_PREFIX: [string, string][] = [
  ...KINDS.map((k): [string, string] => [`${k.toLowerCase().replace(/ /g, "-")}-`, k]),
  ["negative-data-", "Informative failure"],
];

const caches = new Map<string, Catalog>(); // by bucket name ("live" | "staging")
const siCaches = new Map<string, { at: number; si: Map<string, SI> }>();

export function resetCatalog(): void {
  caches.clear();
  siCaches.clear();
}

interface ListedPub {
  slug: string;
  title: string | null;
  subtitle: string | null;
  abstract: string | null;
  doi: string | null;
  createdAt: string;
  tags: string[] | null;
  contributors: Contributor[] | null;
  latestVersionNumber: number | null;
  state: string;
  numComments: number | null;
}

interface PubDetail {
  publication: Partial<Omit<ListedPub, "latestVersionNumber" | "numComments">> & {
    versionNumber?: number | null;
    body?: string | null;
    license?: string | null;
    versions?: StacksVersion[];
    mediaAssets?: MediaAsset[];
    linkedAssets?: LinkedAsset[];
    stats?: Record<string, number> | null;
  };
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "publications.afh.org" },
    // Cache The Stacks' answers briefly, but never its errors.
    cf: { cacheTtlByStatus: { "200-299": 120, "400-599": 0 }, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export function kindOf(tags: string[], slug: string): { kind: string; topics: string[] } {
  const i = tags.findIndex((t) => KIND_BY_TAG.has(t.trim().toLowerCase()));
  if (i >= 0) {
    const kind = KIND_BY_TAG.get(tags[i].trim().toLowerCase()) as string;
    return { kind, topics: tags.filter((_, j) => j !== i) };
  }
  const fromSlug = KIND_BY_SLUG_PREFIX.find(([prefix]) => slug.startsWith(prefix))?.[1];
  return { kind: fromSlug ?? "Publication", topics: tags };
}

// Links in a post's text to SI on this site: publications.afh.org/<slug>/si/v<N>/..., or the
// old form without "si/", which released posts print and which redirects to the new one.
const SI_LINK = /https?:\/\/publications\.afh\.org\/([a-z0-9][a-z0-9-]*)\/(?:si\/)?v(\d+)\//g;

export function siLinks(body: string | null | undefined): { slug: string; version: number }[] {
  const seen = new Set<string>();
  const out: { slug: string; version: number }[] = [];
  for (const m of (body ?? "").matchAll(SI_LINK)) {
    const key = `${m[1]}/${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ slug: m[1], version: Number(m[2]) });
  }
  return out;
}

const detailUrl = (env: Env, slug: string) => `${env.STACKS_API}/publications/p/${encodeURIComponent(slug)}`;

/** The org listing's fields, read from a post's own record. */
function asListed(d: PubDetail): ListedPub | null {
  const p = d.publication;
  if (!p.slug || !p.createdAt) return null;
  return {
    slug: p.slug,
    title: p.title ?? null,
    subtitle: p.subtitle ?? null,
    abstract: p.abstract ?? null,
    doi: p.doi ?? null,
    createdAt: p.createdAt,
    tags: p.tags ?? null,
    contributors: p.contributors ?? null,
    latestVersionNumber: Math.max(p.versionNumber ?? 1, ...(p.versions ?? []).map((v) => v.versionNumber)),
    state: p.state ?? "",
    numComments: null,
  };
}

/** Published posts, newest first: the org's listing, plus posts with SI here that the
 * listing doesn't show yet. A new post can be missing from the listing (and have no orgs on
 * its own record) for a while after release, as linus was on 2026-12-07. */
async function stacksPublications(env: Env, siSlugs: Iterable<string>): Promise<Publication[]> {
  const listed: ListedPub[] = [];
  for (let page = 1; page <= 10; page++) {
    const body = await getJson<{ items: ListedPub[]; pagination: { total: number; perPage: number } }>(
      `${env.STACKS_API}/orgs/${encodeURIComponent(env.STACKS_ORG)}/publications?perPage=100&page=${page}`,
    );
    listed.push(...body.items);
    if (listed.length >= body.pagination.total || body.items.length === 0) break;
  }
  const inListing = new Set(listed.map((p) => p.slug));
  const unlisted = [...new Set(siSlugs)].filter((slug) => !inListing.has(slug)).slice(0, MAX_UNLISTED);
  const known = new Map<string, PubDetail>();
  for (const d of await Promise.all(unlisted.map((slug) => getJson<PubDetail>(detailUrl(env, slug)).catch(() => null)))) {
    const p = d && asListed(d);
    if (d && p) {
      listed.push(p);
      known.set(p.slug, d);
    }
  }
  const pubs = listed
    .filter((p) => p.state === "PUBLISHED" && p.slug)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const details = await Promise.all(
    pubs.map((p, i) =>
      known.get(p.slug) ?? (i < MAX_DETAILS ? getJson<PubDetail>(detailUrl(env, p.slug)).catch(() => null) : undefined),
    ),
  );
  return pubs.map((p, i) => {
    const d = details[i]?.publication;
    const { kind, topics } = kindOf(p.tags ?? [], p.slug);
    const image = (d?.mediaAssets ?? []).find((m) => m.kind === "image" && m.publicUrl) ?? null;
    return {
      slug: p.slug,
      title: p.title ?? p.slug,
      subtitle: p.subtitle,
      abstract: p.abstract,
      doi: p.doi,
      createdAt: p.createdAt,
      kind,
      topics,
      contributors: [...(p.contributors ?? [])].sort((a, b) => a.priority - b.priority),
      latestVersion: p.latestVersionNumber ?? 1,
      versions: [...(d?.versions ?? [])].sort((a, b) => a.versionNumber - b.versionNumber),
      license: d?.license ?? null,
      image,
      linkedAssets: d?.linkedAssets ?? [],
      numComments: p.numComments ?? 0,
      stats: d?.stats ?? null,
      detailsKnown: d !== undefined,
      siLinks: siLinks(d?.body),
    };
  });
}

/** Released SI versions in a bucket, by slug, including SI another slug's release shares
 * with it (`covers`). Only prefixes are listed, never every file. */
export async function loadSI(bucket: R2Bucket, key: SiteName, now = Date.now()): Promise<Map<string, SI>> {
  const hit = siCaches.get(key);
  if (hit && now - hit.at < SI_TTL_MS) return hit.si;
  const slugs = await listPrefixes(bucket, "");
  const out = new Map<string, SI>();
  const entry = (slug: string): SI => {
    let si = out.get(slug);
    if (!si) {
      si = { slug, releases: [], shared: [] };
      out.set(slug, si);
    }
    return si;
  };
  const all = await Promise.all(
    slugs
      .map((p) => p.replace(/\/$/, ""))
      .filter((slug) => !slug.startsWith("_"))
      .map(async (slug) => ({ slug, releases: await loadReleases(bucket, slug, key) })),
  );
  for (const { slug, releases } of all) {
    if (releases.length) entry(slug).releases.push(...releases);
  }
  for (const { releases } of all) {
    for (const r of releases) {
      for (const c of r.covers ?? []) entry(c.slug).shared.push({ release: r, pages: c.pages });
    }
  }
  siCaches.set(key, { at: now, si: out });
  return out;
}

export async function loadReleases(bucket: R2Bucket, slug: string, site: SiteName): Promise<Release[]> {
  const versions = (await listPrefixes(bucket, `${slug}/`))
    .map((p) => /^[^/]+\/v(\d+)\/$/.exec(p))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));
  const releases = await Promise.all(versions.map((v) => loadRelease(bucket, slug, v, site)));
  return releases.filter((r): r is Release => r !== null).sort((a, b) => a.version - b.version);
}

const releaseCache = new Map<string, Release>();

/** True when a parsed _release.json has the shape the site relies on and names the slug,
 * version and site it is stored under. Anything else is ignored, never served. */
export function isRelease(x: unknown, slug: string, version: number, site: SiteName): x is Release {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Partial<Release>;
  const files = r.files === undefined || (Array.isArray(r.files) && r.files.every((f) => typeof f?.path === "string" && typeof f.size === "number"));
  return r.slug === slug && r.version === version && r.site === site && typeof r.released === "string" && files && (r.files !== undefined || typeof r.files_list === "string");
}

export async function loadRelease(bucket: R2Bucket, slug: string, version: number, site: SiteName): Promise<Release | null> {
  const immutable = site === "live"; // staging versions can be replaced
  const key = `${slug}/v${version}/_release.json`;
  if (immutable) {
    const hit = releaseCache.get(key);
    if (hit) return hit;
  }
  const obj = await bucket.get(key);
  if (!obj) return null;
  let release: unknown;
  try {
    release = await obj.json();
  } catch {
    console.warn(`${key}: not JSON; ignored`);
    return null;
  }
  if (!isRelease(release, slug, version, site)) {
    console.warn(`${key}: not a release for ${slug} v${version} on ${site}; ignored`);
    return null;
  }
  if (immutable) {
    if (releaseCache.size > 1000) releaseCache.clear();
    releaseCache.set(key, release);
  }
  return release;
}

export function forgetReleases(): void {
  releaseCache.clear();
}

async function listPrefixes(bucket: R2Bucket, prefix: string): Promise<string[]> {
  const out: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, delimiter: "/", cursor });
    out.push(...page.delimitedPrefixes);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function loadCatalog(env: Env, staging: boolean, now = Date.now()): Promise<Catalog> {
  const key = staging ? "staging" : "live";
  const bucket = staging ? env.STAGING : env.LIVE;
  const cached = caches.get(key);
  const si = await loadSI(bucket, key, now);
  if (cached && now - cached.builtAt < TTL_MS) return { ...cached, si };
  try {
    const publications = await stacksPublications(env, si.keys());
    const catalog: Catalog = { publications, si, stacksOk: true, builtAt: now };
    caches.set(key, catalog);
    return catalog;
  } catch (err) {
    console.error("The Stacks didn't answer:", err);
    const stale: Catalog = { publications: cached?.publications ?? [], si, stacksOk: false, builtAt: now - TTL_MS + 30_000 };
    caches.set(key, stale);
    return stale;
  }
}
