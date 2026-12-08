// publications.afh.org (and publications-staging.afh.org): AFH's publications on The Stacks,
// each joined to the supporting information (SI) this site hosts.
//
//   /                         every publication, newest first, from The Stacks' public API
//   /<slug>/                  one publication: abstract, versions, DOI, citation and its SI
//   /<slug>/si/v<N>/...       SI version N, served exactly as uploaded; never changes once
//                             released on the live site (written by `afh-publish si push`)
//   /<slug>/v<N>/...          the old form of the same address: a permanent redirect, since
//                             released Stacks posts print it
//   /index.json /feed.xml     the catalog for machines, and an Atom feed
//   /sitemap.xml /robots.txt /_static/*
//
// Only versions sealed by their _release.json are served, and only the files it lists, so a
// half-finished upload is never visible. No header forbids framing: SI figures are embedded
// in posts on The Stacks and in other SI pages.

import { CACHE, decodePath, encodePath, forMethod, hasDotSegment, methodNotAllowed, respond as send, serveObject, serveStatic, serverError } from "../shared/http";
import { loadCatalog, loadRelease, loadReleases } from "./catalog";
import * as pages from "./pages";
import { redirectFor } from "./redirects";
import type { Env, Release, ReleaseFile } from "./types";

const SHORT = "public, max-age=300";
const CLAIM = "_claim.json"; // written by `si push` while a live release is in progress

export { resetCatalog } from "./catalog";

interface Ctx extends pages.View {
  bucket: R2Bucket;
}

/** Staging is never cached or indexed, whatever the page. */
function siteHeaders(ctx: Ctx, extra: Record<string, string> = {}): Record<string, string> {
  return ctx.staging ? { "x-robots-tag": "noindex, nofollow", ...extra } : extra;
}

function respond(body: BodyInit | null, status: number, type: string, ctx: Ctx, cache = SHORT, extra: Record<string, string> = {}): Response {
  return send(body, status, type, { cache: ctx.staging ? CACHE.none : cache, headers: siteHeaders(ctx, extra) });
}

const html = (body: string, ctx: Ctx, status = 200) => respond(body, status, "text/html; charset=utf-8", ctx);
const redirect = (to: string, ctx: Ctx, cache = SHORT) => respond(null, 301, "text/plain; charset=utf-8", ctx, cache, { location: to });
const notFound = (ctx: Ctx) => respond(pages.notFound(ctx), 404, "text/html; charset=utf-8", ctx, CACHE.notFound);

function staticFile(rel: string, ctx: Ctx): Response {
  // bar.js is the findings site's header bar; this site doesn't use it.
  return serveStatic(rel, { deny: ["bar.js"], headers: siteHeaders(ctx) }) ?? notFound(ctx);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.hostname !== new URL(env.SITE_URL).hostname && url.hostname !== env.STAGING_HOST) {
      // An old SI address routed here: send it to the release, or on to its origin.
      const to = req.method === "GET" || req.method === "HEAD" ? redirectFor(url, env.REDIRECTS ?? []) : null;
      if (to) return new Response(null, { status: 301, headers: { location: to, "cache-control": CACHE.hour } });
      return fetch(req);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed();
    const staging = url.hostname === env.STAGING_HOST;
    const ctx: Ctx = {
      env,
      staging,
      bucket: staging ? env.STAGING : env.LIVE,
      site: staging ? `https://${env.STAGING_HOST}` : env.SITE_URL.replace(/\/$/, ""),
    };
    try {
      return forMethod(req, await route(req, url, ctx));
    } catch (err) {
      return serverError(err);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, url: URL, ctx: Ctx): Promise<Response> {
  const path = decodePath(url);
  if (path === null) return notFound(ctx);
  switch (path) {
    case "/":
      return html(pages.home(await loadCatalog(ctx.env, ctx.staging), ctx, url.searchParams.get("type")), ctx);
    case "/index.json":
      return respond(JSON.stringify(pages.catalogJson(await loadCatalog(ctx.env, ctx.staging), ctx), null, 1), 200, "application/json; charset=utf-8", ctx, SHORT, {
        "access-control-allow-origin": "*",
      });
    case "/feed.xml":
      return respond(pages.feed(await loadCatalog(ctx.env, ctx.staging), ctx), 200, "application/atom+xml; charset=utf-8", ctx);
    case "/sitemap.xml":
      return respond(pages.sitemap(await loadCatalog(ctx.env, ctx.staging), ctx), 200, "application/xml; charset=utf-8", ctx);
    case "/robots.txt":
      return respond(
        ctx.staging ? "User-agent: *\nDisallow: /\n" : `User-agent: *\nAllow: /\nSitemap: ${ctx.site}/sitemap.xml\n`,
        200,
        "text/plain; charset=utf-8",
        ctx,
      );
    case "/favicon.ico":
      return staticFile("favicon.svg", ctx);
  }
  if (path.startsWith("/_static/")) return staticFile(path.slice("/_static/".length), ctx);

  const m = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)(\/.*)?$/.exec(path);
  if (!m) return notFound(ctx);
  const [, slug, rest] = m;
  if (rest === undefined) return redirect(`/${slug}/${url.search}`, ctx);
  if (hasDotSegment(rest)) return notFound(ctx);

  if (rest === "/") {
    const catalog = await loadCatalog(ctx.env, ctx.staging);
    const pub = catalog.publications.find((p) => p.slug === slug) ?? null;
    const si = catalog.si.get(slug);
    // The catalog's SI view is up to 30 s old; a slug it doesn't list may have SI released since.
    const releases = si?.releases ?? (await loadReleases(ctx.bucket, slug, ctx.staging ? "staging" : "live"));
    const shared = si?.shared ?? [];
    if (!pub && !releases.length && !shared.length) return notFound(ctx);
    return html(pages.publication(pub, slug, releases, shared, catalog, ctx), ctx);
  }

  // The old address of SI version N, printed in released posts: the same file under /si/.
  const old = /^\/v(\d+)(\/.*)?$/.exec(rest);
  if (old) return redirect(`${pages.siPath(slug, Number(old[1]))}${encodePath((old[2] ?? "/").slice(1))}${url.search}`, ctx, CACHE.hour);

  if (rest === "/si" || rest === "/si/") return redirect(`/${slug}/#si`, ctx);
  const vm = /^\/si\/v(\d+)(\/.*)?$/.exec(rest);
  if (!vm) return notFound(ctx);
  const version = Number(vm[1]);
  if (vm[2] === undefined) return redirect(`${pages.siPath(slug, version)}${url.search}`, ctx);
  const release = await loadRelease(ctx.bucket, slug, version, ctx.staging ? "staging" : "live");
  if (!release) return notFound(ctx);
  return serveFile(req, ctx, release, { key: `${slug}/v${version}/`, url: pages.siPath(slug, version) }, vm[2].slice(1));
}

/** A version's place in the bucket and on the site, both ending in "/". `key` comes from the
 * URL (and matches the release, which loadRelease checked). */
interface Where {
  key: string;
  url: string;
}

async function serveFile(req: Request, ctx: Ctx, release: Release, at: Where, rel: string): Promise<Response> {
  if (rel === "_release.json") {
    return respond(JSON.stringify(release, null, 1), 200, "application/json; charset=utf-8", ctx, CACHE.immutable, { "access-control-allow-origin": "*" });
  }
  if (rel === CLAIM) return notFound(ctx);
  return release.files ? serveListed(req, ctx, release, release.files, at, rel) : serveLarge(req, ctx, release, at, rel);
}

function fileResponse(req: Request, ctx: Ctx, key: string, type?: string): Promise<Response | null> {
  const isHtml = /\.html?$/i.test(key);
  return serveObject(req, ctx.bucket, key, {
    cache: ctx.staging ? CACHE.none : isHtml ? CACHE.hour : CACHE.immutable,
    fallbackType: type,
    headers: siteHeaders(ctx, { "access-control-allow-origin": "*" }),
  });
}

/** A version that lists its files in _release.json: only those files are served. */
async function serveListed(req: Request, ctx: Ctx, release: Release, files: ReleaseFile[], at: Where, relIn: string): Promise<Response> {
  let rel = relIn;
  const isDir = rel === "" || rel.endsWith("/");
  const dir = rel.replace(/\/$/, "");
  const inDir = (f: { path: string }) => (dir === "" ? true : f.path.startsWith(`${dir}/`));
  if (isDir || (!files.some((f) => f.path === rel) && files.some(inDir))) {
    if (!isDir) return redirect(`${at.url}${encodePath(rel)}/`, ctx);
    const index = dir === "" ? "index.html" : `${dir}/index.html`;
    if (files.some((f) => f.path === index)) {
      rel = index;
    } else if (files.some(inDir)) {
      return html(pages.listing(release, dir, listedEntries(files, dir), await publicationFor(ctx, release.slug), ctx), ctx);
    } else {
      return notFound(ctx);
    }
  }
  const file = files.find((f) => f.path === rel);
  if (!file) return notFound(ctx);
  return (await fileResponse(req, ctx, at.key + rel, file.type)) ?? notFound(ctx);
}

/** A version too big to list its files inline (more than 2,000): every object under the
 * sealed prefix is served, and folders are listed from the bucket. */
async function serveLarge(req: Request, ctx: Ctx, release: Release, at: Where, rel: string): Promise<Response> {
  const prefix = at.key;
  if (rel === "" || rel.endsWith("/")) {
    const index = await fileResponse(req, ctx, `${prefix}${rel}index.html`, "text/html; charset=utf-8");
    if (index) return index;
    const page = await ctx.bucket.list({ prefix: `${prefix}${rel}`, delimiter: "/", limit: 1000 });
    if (!page.objects.length && !page.delimitedPrefixes.length) return notFound(ctx);
    const at = prefix.length + rel.length;
    const entries: pages.ListEntry[] = [
      ...page.delimitedPrefixes.map((p) => ({ name: p.slice(at).replace(/\/$/, ""), size: null, isDir: true })),
      ...page.objects
        .filter((o) => rel !== "" || !/\/(_claim|_release)\.json$/.test(o.key))
        .map((o) => ({ name: o.key.slice(at), size: o.size, isDir: false })),
    ];
    const pub = await publicationFor(ctx, release.slug);
    return html(pages.listing(release, rel.replace(/\/$/, ""), entries, pub, ctx, page.truncated), ctx);
  }
  const file = await fileResponse(req, ctx, prefix + rel);
  if (file) return file;
  const folder = await ctx.bucket.list({ prefix: `${prefix}${rel}/`, limit: 1 });
  return folder.objects.length ? redirect(`${at.url}${encodePath(rel)}/`, ctx) : notFound(ctx);
}

async function publicationFor(ctx: Ctx, slug: string) {
  const catalog = await loadCatalog(ctx.env, ctx.staging);
  return catalog.publications.find((p) => p.slug === slug) ?? null;
}

function listedEntries(files: ReleaseFile[], dir: string): pages.ListEntry[] {
  const prefix = dir ? `${dir}/` : "";
  const entries = new Map<string, pages.ListEntry>();
  for (const f of files) {
    if (!f.path.startsWith(prefix)) continue;
    const [head, ...more] = f.path.slice(prefix.length).split("/");
    const e = entries.get(head) ?? { name: head, size: 0, isDir: more.length > 0, title: more.length ? undefined : f.title };
    e.size = (e.size ?? 0) + f.size;
    entries.set(head, e);
  }
  return [...entries.values()];
}
