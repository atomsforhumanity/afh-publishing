import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { resetCatalog } from "../../src/publications/index";
import { forgetReleases, kindOf } from "../../src/publications/catalog";

const LIVE = "https://publications.afh.org";
const STAGING = "https://publications-staging.afh.org";
const API = "https://api.thestacks.org/api/v1";

const jan = { firstName: "Jan", lastName: "Estrada", orcid: "0000-0002-8063-8623", inByline: true, priority: 1, roles: ["Writing"] };
const ada = { firstName: "Ada", lastName: "Example", orcid: null, inByline: true, priority: 2 };
const listed = [
  {
    slug: "method-reaction-channel-sampling",
    title: "Reaction channel sampling from conformer pairs and atom mappings",
    subtitle: "To find the lowest TS, start a path from every conformer pair.",
    abstract: "Which TS lies lowest?\n\nWe sample conformer pairs <and> atom mappings.",
    doi: "10.82153/jkzg-3q44",
    createdAt: "2026-12-04T05:15:23.115Z",
    tags: ["Method", "transition states"],
    contributors: [ada, jan],
    latestVersionNumber: 2,
    state: "PUBLISHED",
    numComments: 3,
  },
  {
    slug: "dataset-reaction-qm-gxtb-reference-ts",
    title: "Reaction-QM transition states <reoptimized> at g-xTB",
    subtitle: "111,169 TSs.",
    abstract: "Data.",
    doi: "10.82153/7a8b-k763",
    createdAt: "2026-12-04T06:00:00.000Z",
    tags: ["Dataset", "Reaction-QM"],
    contributors: [jan],
    latestVersionNumber: 1,
    state: "PUBLISHED",
    numComments: 0,
  },
  {
    slug: "observation-endpoint-disagreements",
    title: "IRC endpoint disagreements",
    subtitle: "Some endpoints differ.",
    abstract: "Obs.",
    doi: "10.82153/jdq9-e061",
    createdAt: "2026-12-04T05:16:56.165Z",
    tags: ["Observation"],
    contributors: [jan],
    latestVersionNumber: 1,
    state: "PUBLISHED",
    numComments: 0,
  },
  { slug: "draft-thing", title: "Draft", createdAt: "2026-12-05T00:00:00Z", state: "DRAFT", tags: [], contributors: [] },
];
const details: Record<string, unknown> = {
  "method-reaction-channel-sampling": {
    publication: {
      license: "CC BY",
      versions: [
        { versionNumber: 2, doi: "10.82153/jkzg-3q44.2", createdAt: "2026-12-10T00:00:00Z", versionDesc: "Fixed a citation" },
        { versionNumber: 1, doi: "10.82153/jkzg-3q44.1", createdAt: "2026-12-04T05:15:23Z", versionDesc: null },
      ],
      mediaAssets: [{ kind: "image", mimeType: "image/png", publicUrl: "https://thestacks-01.s3.amazonaws.com/p/fig1.png", width: 4200, height: 2682 }],
      linkedAssets: [{ type: "Code", url: "https://github.com/atomsforhumanity/mepd", name: "mepd" }],
      stats: { images: 1 },
    },
  },
  "dataset-reaction-qm-gxtb-reference-ts": { publication: { license: "CC0", versions: [], mediaAssets: [], linkedAssets: [] } },
};

const originalDetails = structuredClone(details);

let stacksUp = true;
let stacksCalls = 0;
const realFetch = globalThis.fetch;

function mockStacks(): void {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    stacksCalls++;
    if (!stacksUp) return new Response("down", { status: 503 });
    if (url.startsWith(`${API}/orgs/atoms-for-humanity/publications`)) {
      return Response.json({ items: listed, pagination: { total: listed.length, page: 1, perPage: 100 } });
    }
    const m = /\/publications\/p\/([^/?]+)$/.exec(url);
    if (m && details[m[1]]) return Response.json(details[m[1]]);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const SLUG = "method-reaction-channel-sampling";
const files: Record<string, { body: string; type: string; title?: string }> = {
  "index.html": { body: "<!doctype html><meta charset=utf-8><title>SI contents</title><h1>SI</h1>", type: "text/html; charset=utf-8", title: "SI contents" },
  "figure-tour.html": { body: "<!doctype html><meta charset=utf-8><title>Molecule tour</title><canvas></canvas>", type: "text/html; charset=utf-8", title: "Molecule tour" },
  "data/barriers.csv": { body: "reaction,barrier\nchair,30.1\nboat,35.4\n", type: "text/csv; charset=utf-8" },
  "refs.bib": { body: "@article{x, title={T}}\n", type: "text/x-bibtex; charset=utf-8" },
};

async function release(bucket: R2Bucket, slug: string, version: number, site: string, opts: { feature?: string; omit?: string[] } = {}): Promise<void> {
  const listedFiles = [];
  for (const [path, f] of Object.entries(files)) {
    await bucket.put(`${slug}/v${version}/${path}`, f.body, { httpMetadata: { contentType: f.type } });
    if (opts.omit?.includes(path)) continue;
    listedFiles.push({ path, size: f.body.length, sha256: "0".repeat(64), type: f.type, ...(f.title ? { title: f.title } : {}) });
  }
  await bucket.put(
    `${slug}/v${version}/_release.json`,
    JSON.stringify({ schema: "afh-publications-release/1", slug, version, site, released: "2026-12-05T10:00:00Z", publisher: "Ada", tool: "test", entry: "index.html", feature: opts.feature ?? null, files: listedFiles }),
  );
}

const testEnv = { ...env };
const get = (url: string, init?: RequestInit) => worker.fetch(new Request(url, init), testEnv);

beforeAll(async () => {
  await release(env.LIVE, SLUG, 1, "live", { feature: "figure-tour.html", omit: ["refs.bib"] });
  // An interrupted upload: files without a _release.json.
  await env.LIVE.put(`${SLUG}/v2/index.html`, "half", { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  // SI for a post that isn't public yet (e.g. a draft under review), on staging only.
  await release(env.STAGING, "result-linus-flagship", 1, "staging");
  // A large shared SI (file list not inline) under another slug, covering the dataset post.
  const big = "result-shared-big-si";
  await env.LIVE.put(`${big}/v1/index.html`, "<!doctype html><title>Contents · SI</title><h1>Big SI</h1>", { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  await env.LIVE.put(`${big}/v1/s/claisen.html`, "<!doctype html><title>W8 Claisen · SI</title>claisen", { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  await env.LIVE.put(`${big}/v1/reactions/r1/data.json`, '{"r":1}', { httpMetadata: { contentType: "application/json; charset=utf-8" } });
  await env.LIVE.put(`${big}/v1/files/paths.xyz.gz`, "0123456789", { httpMetadata: { contentType: "application/gzip" } });
  await env.LIVE.put(`${big}/v1/_files.jsonl.gz`, "gz", { httpMetadata: { contentType: "application/gzip" } });
  await env.LIVE.put(
    `${big}/v1/_release.json`,
    JSON.stringify({ schema: "afh-publications-release/1", slug: big, version: 1, site: "live", released: "2026-12-05T10:00:00Z", publisher: "Jan", tool: "test", entry: "index.html", feature: null,
      file_count: 4, total_bytes: 120, files_list: "_files.jsonl.gz",
      pages: [{ path: "index.html", title: "Contents · SI" }, { path: "s/claisen.html", title: "W8 Claisen · SI" }],
      covers: [
        { slug: "dataset-reaction-qm-gxtb-reference-ts", pages: ["s/claisen.html#table-w8-1", "index.html"] },
        { slug: "observation-endpoint-disagreements", pages: ["s/claisen.html"] },
      ] }),
  );
  // A version whose folder has no index.html, to get a generated listing.
  await env.LIVE.put("dataset-reaction-qm-gxtb-reference-ts/v1/tables/ts.csv", "a,b\n1,2\n", { httpMetadata: { contentType: "text/csv; charset=utf-8" } });
  await env.LIVE.put(
    "dataset-reaction-qm-gxtb-reference-ts/v1/_release.json",
    JSON.stringify({ schema: "afh-publications-release/1", slug: "dataset-reaction-qm-gxtb-reference-ts", version: 1, site: "live", released: "2026-12-05T10:00:00Z", publisher: null, tool: "test", entry: null, files: [{ path: "tables/ts.csv", size: 8, sha256: "1".repeat(64), type: "text/csv; charset=utf-8" }] }),
  );
});

beforeEach(() => {
  for (const k of Object.keys(details)) delete details[k];
  Object.assign(details, structuredClone(originalDetails));
  stacksUp = true;
  stacksCalls = 0;
  resetCatalog();
  forgetReleases();
  mockStacks();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("home", () => {
  it("lists published posts newest first, with the latest featured and SI badges", async () => {
    const res = await get(`${LIVE}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const body = await res.text();
    expect(body).toContain('aria-label="Latest publication"');
    const featuredAt = body.indexOf("Latest publication");
    expect(body.indexOf("Reaction-QM transition states &lt;reoptimized&gt;")).toBeGreaterThan(featuredAt); // escaped
    expect(body.indexOf("Reaction-QM transition states")).toBeLessThan(body.indexOf("Reaction channel sampling from"));
    expect(body).not.toContain("Draft");
    expect(body).toContain(`<a class="si-badge" href="/${SLUG}/si/v1/">Interactive SI</a>`);
    expect(body).toContain("Version 2");
    expect(body).toContain("Jan Estrada");
    expect(body).toContain('href="/?type=method"');
    expect(body).toContain("https://thestacks-01.s3.amazonaws.com/p/fig1.png");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBeNull();
    // Search: [hidden] wins over the rows' display:grid.
    // The featured card isn't filtered; the list has every publication, the latest included.
    expect(body).not.toMatch(/<section class="featured"[^>]*data-text=/);
    expect(body.match(/<li class="[^"]*" data-text="/g)?.length).toBe(3);
    expect(body).toContain("[hidden]{display:none!important}");
  });

  it("offers a filter for every Stacks type, faded when there are none yet", async () => {
    const body = await (await get(`${LIVE}/`)).text();
    for (const kind of ["Idea", "Open question", "Observation", "Method", "Result", "Dataset", "Resource", "Informative failure", "Perspective"]) {
      expect(body).toContain(`>${kind} <span class="n">`);
    }
    expect(body).toMatch(/class="chip k-resource none-yet" href="\/\?type=resource"/);
    expect(body).not.toMatch(/class="chip k-method none-yet"/);
    const resource = await (await get(`${LIVE}/?type=resource`)).text();
    expect(resource).toContain("No resource publications yet.");
  });

  it("reads a post's type from its tag, either negative-data tag, or its slug", () => {
    expect(kindOf(["Resource", "linus"], "x").kind).toBe("Resource");
    expect(kindOf(["informative failure"], "x").kind).toBe("Informative failure");
    expect(kindOf(["Negative data", "g-xTB"], "x")).toEqual({ kind: "Informative failure", topics: ["g-xTB"] });
    expect(kindOf([], "open-question-why-tss-move").kind).toBe("Open question");
    expect(kindOf([], "negative-data-foo").kind).toBe("Informative failure");
    expect(kindOf(["linus"], "linus-electronic-structure-program").kind).toBe("Publication");
  });

  it("filters by type in the URL", async () => {
    const body = await (await get(`${LIVE}/?type=dataset`)).text();
    expect(body).toContain("Dataset publications");
    expect(body).not.toContain("Reaction channel sampling from");
    expect(body).toMatch(/aria-current="page">Dataset/);
  });

  it("keeps working, with a notice, when The Stacks is down", async () => {
    stacksUp = false;
    const res = await get(`${LIVE}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("didn't answer");
    // The SI is still served.
    expect((await get(`${LIVE}/${SLUG}/si/v1/figure-tour.html`)).status).toBe(200);
  });

  it("caches the catalog between requests", async () => {
    await get(`${LIVE}/`);
    const calls = stacksCalls;
    await get(`${LIVE}/`);
    await get(`${LIVE}/${SLUG}/`);
    expect(stacksCalls).toBe(calls);
  });
});

describe("publication page", () => {
  it("joins the Stacks post to its SI", async () => {
    const res = await get(`${LIVE}/${SLUG}/`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Reaction channel sampling from conformer pairs and atom mappings");
    expect(body).toContain("<p>We sample conformer pairs &lt;and&gt; atom mappings.</p>");
    expect(body).toContain("https://thestacks.org/publications/method-reaction-channel-sampling");
    expect(body).toContain("https://thestacks.org/publications/method-reaction-channel-sampling/v2");
    expect(body).toContain("Fixed a citation");
    expect(body).toContain('href="https://doi.org/10.82153/jkzg-3q44.1"'); // SI v1 goes with Stacks v1
    expect(body).toContain('<iframe src="/method-reaction-channel-sampling/si/v1/figure-tour.html" title="Molecule tour"');
    expect(body).toContain(">Molecule tour</a>");
    expect(body).toContain("SI version 1");
    expect(body).not.toContain("SI version 2"); // never sealed
    expect(body).toContain("Estrada J"); // citation
    expect(body).toContain("doi = {10.82153/jkzg-3q44}");
    expect(body).toContain('href="https://orcid.org/0000-0002-8063-8623"');
    expect(body).toContain(">mepd</a>");
  });

  it("redirects to the slash form and 404s unknown slugs", async () => {
    const res = await get(`${LIVE}/${SLUG}`, { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`/${SLUG}/`);
    expect((await get(`${LIVE}/no-such-thing/`)).status).toBe(404);
  });
});

describe("SI files", () => {
  it("serves released files with charset, no framing limits, and long caching", async () => {
    const res = await get(`${LIVE}/${SLUG}/si/v1/data/barriers.csv`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("x-frame-options")).toBeNull();
    expect(res.headers.get("content-security-policy")).toBeNull();
    expect(await res.text()).toContain("chair,30.1");

    const page = await get(`${LIVE}/${SLUG}/si/v1/`);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await page.text()).toContain("<h1>SI</h1>"); // served as uploaded, nothing injected
  });

  it("serves byte ranges", async () => {
    const res = await get(`${LIVE}/${SLUG}/si/v1/data/barriers.csv`, { headers: { range: "bytes=0-7" } });
    expect(res.status).toBe(206);
    expect(await res.text()).toBe("reaction");
  });

  it("serves only files the release lists, and only sealed versions", async () => {
    expect((await get(`${LIVE}/${SLUG}/si/v1/refs.bib`)).status).toBe(404); // uploaded but not listed
    expect((await get(`${LIVE}/${SLUG}/si/v2/`)).status).toBe(404); // no _release.json
    expect((await get(`${LIVE}/${SLUG}/si/v1/../v2/index.html`)).status).toBe(404);
    const rel = await get(`${LIVE}/${SLUG}/si/v1/_release.json`);
    expect(((await rel.json()) as { version: number }).version).toBe(1);
  });

  it("lists a folder without index.html, and redirects folders to their slash form", async () => {
    const res = await get(`${LIVE}/dataset-reaction-qm-gxtb-reference-ts/si/v1/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('href="/dataset-reaction-qm-gxtb-reference-ts/si/v1/tables/"');
    const dir = await get(`${LIVE}/dataset-reaction-qm-gxtb-reference-ts/si/v1/tables`, { redirect: "manual" });
    expect(dir.status).toBe(301);
    expect(dir.headers.get("location")).toBe("/dataset-reaction-qm-gxtb-reference-ts/si/v1/tables/");
  });
});

describe("large and shared SI", () => {
  it("serves any object of a sealed large version, lists folders from the bucket", async () => {
    const big = "result-shared-big-si";
    const page = await get(`${LIVE}/${big}/si/v1/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<h1>Big SI</h1>");
    const data = await get(`${LIVE}/${big}/si/v1/reactions/r1/data.json`);
    expect(data.status).toBe(200);
    expect(data.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(data.headers.get("cache-control")).toContain("immutable");
    const head = await get(`${LIVE}/${big}/si/v1/files/paths.xyz.gz`, { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe("10");
    const ranged = await get(`${LIVE}/${big}/si/v1/files/paths.xyz.gz`, { headers: { range: "bytes=2-4" } });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe("234");
    const folder = await get(`${LIVE}/${big}/si/v1/reactions/`);
    expect(folder.status).toBe(200);
    expect(await folder.text()).toContain(`href="/${big}/si/v1/reactions/r1/"`);
    const redirect = await get(`${LIVE}/${big}/si/v1/reactions`, { redirect: "manual" });
    expect(redirect.status).toBe(301);
    expect((await get(`${LIVE}/${big}/si/v1/nope.html`)).status).toBe(404);
    expect((await get(`${LIVE}/${big}/si/v2/`)).status).toBe(404);
  });

  it("links a covered publication to the shared SI and the pages it cites", async () => {
    const body = await (await get(`${LIVE}/dataset-reaction-qm-gxtb-reference-ts/`)).text();
    expect(body).toContain("Shared SI, version 1");
    expect(body).toContain('href="/result-shared-big-si/si/v1/s/claisen.html#table-w8-1">W8 Claisen</a>');
    expect(body).toContain('href="/result-shared-big-si/si/v1/index.html">Contents</a>');
    // Its own SI comes first; the shared one is listed below it.
    expect(body).toContain('<a class="button" href="/dataset-reaction-qm-gxtb-reference-ts/si/v1/">Interactive SI →</a>');
    expect(body.indexOf("SI version 1")).toBeLessThan(body.indexOf("Shared SI, version 1"));
    // A publication with no SI of its own links straight to the pages it cites.
    const obs = await (await get(`${LIVE}/observation-endpoint-disagreements/`)).text();
    expect(obs).toContain('<a class="button" href="/result-shared-big-si/si/v1/s/claisen.html">Interactive SI →</a>');
    expect(obs).toContain("shares its supporting information with 2 other publications");
    const home = await (await get(`${LIVE}/?type=observation`)).text();
    expect(home).toContain('<a class="si-badge" href="/result-shared-big-si/si/v1/s/claisen.html">Interactive SI</a>');
    const index = (await (await get(`${LIVE}/index.json`)).json()) as { publications: { slug: string; shared_si: { hosted_by: string; pages: string[] }[] }[] };
    const ds = index.publications.find((p) => p.slug === "dataset-reaction-qm-gxtb-reference-ts")!;
    expect(ds.shared_si[0].hosted_by).toBe("result-shared-big-si");
    expect(ds.shared_si[0].pages[0]).toBe(`${LIVE}/result-shared-big-si/si/v1/s/claisen.html#table-w8-1`);
  });
});

describe("staging", () => {
  it("is clearly not permanent: banner, noindex, no-store", async () => {
    const res = await get(`${STAGING}/`);
    const body = await res.text();
    expect(body).toContain("<strong>Staging.</strong>");
    expect(body).toContain("result-linus-flagship"); // SI without a public post yet
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(await (await get(`${STAGING}/robots.txt`)).text()).toContain("Disallow: /");
    const file = await get(`${STAGING}/result-linus-flagship/si/v1/figure-tour.html`);
    expect(file.status).toBe(200);
    expect(file.headers.get("cache-control")).toBe("no-store");
    expect(file.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    // Live doesn't see staging.
    expect((await get(`${LIVE}/result-linus-flagship/si/v1/figure-tour.html`)).status).toBe(404);
    expect((await get(`${STAGING}/result-linus-flagship/`)).status).toBe(200);
  });
});

describe("old addresses", () => {
  it("redirects public.afh.org/mepd-channels path for path, and leaves the rest alone", async () => {
    const cases: [string, string][] = [
      ["https://public.afh.org/mepd-channels", "https://publications.afh.org/method-reaction-channel-sampling/si/v1/"],
      ["https://public.afh.org/mepd-channels/", "https://publications.afh.org/method-reaction-channel-sampling/si/v1/"],
      ["https://public.afh.org/mepd-channels/s/claisen.html", "https://publications.afh.org/method-reaction-channel-sampling/si/v1/s/claisen.html"],
      ["https://public.afh.org/mepd-channels/reactions/index.html?set=valid", "https://publications.afh.org/method-reaction-channel-sampling/si/v1/reactions/index.html?set=valid"],
      ["https://public.afh.org/mepd-channels/files/irc_paths.xyz.gz", "https://publications.afh.org/method-reaction-channel-sampling/si/v1/files/irc_paths.xyz.gz"],
    ];
    for (const [from, to] of cases) {
      const res = await get(from, { redirect: "manual" });
      expect(res.status, from).toBe(301);
      expect(res.headers.get("location"), from).toBe(to);
    }
    // stacks/ wasn't moved, and other paths aren't ours: both go on to the old origin.
    globalThis.fetch = vi.fn(async () => new Response("origin")) as typeof fetch;
    expect(await (await get("https://public.afh.org/mepd-channels/stacks/x.md")).text()).toBe("origin");
    expect(await (await get("https://public.afh.org/mepd-channels/stacks")).text()).toBe("origin");
    expect(await (await get("https://public.afh.org/mepd-channelsX/")).text()).toBe("origin");
    expect(await (await get("https://public.afh.org/mepd-channels/", { method: "POST" })).text()).toBe("origin");
  });

  it("redirects SI's old /<slug>/v<N>/ addresses, which released posts print, to /<slug>/si/v<N>/", async () => {
    const cases: [string, string][] = [
      [`${LIVE}/${SLUG}/v1`, `/${SLUG}/si/v1/`],
      [`${LIVE}/${SLUG}/v1/`, `/${SLUG}/si/v1/`],
      [`${LIVE}/${SLUG}/v1/figure-tour.html`, `/${SLUG}/si/v1/figure-tour.html`],
      [`${LIVE}/${SLUG}/v1/data/barriers.csv?x=1`, `/${SLUG}/si/v1/data/barriers.csv?x=1`],
      [`${LIVE}/result-odd-names/v1/100%25%20done%231.csv`, `/result-odd-names/si/v1/100%25%20done%231.csv`],
      [`${LIVE}/${SLUG}/v9/anything`, `/${SLUG}/si/v9/anything`], // the new address answers 404
      [`${STAGING}/result-linus-flagship/v1/figure-tour.html`, `/result-linus-flagship/si/v1/figure-tour.html`],
    ];
    for (const [from, to] of cases) {
      const res = await get(from, { redirect: "manual" });
      expect(res.status, from).toBe(301);
      expect(res.headers.get("location"), from).toBe(to);
    }
    const head = await get(`${LIVE}/${SLUG}/v1/data/barriers.csv`, { method: "HEAD", redirect: "manual" });
    expect(head.status).toBe(301);
    expect((await get(`${LIVE}/${SLUG}/v1/`, { redirect: "manual" })).headers.get("cache-control")).toBe("public, max-age=3600");
    // /<slug>/si/ itself goes to the publication's SI section; /si/v<N> gains its slash.
    expect((await get(`${LIVE}/${SLUG}/si/`, { redirect: "manual" })).headers.get("location")).toBe(`/${SLUG}/#si`);
    expect((await get(`${LIVE}/${SLUG}/si/v1`, { redirect: "manual" })).headers.get("location")).toBe(`/${SLUG}/si/v1/`);
    expect((await get(`${LIVE}/${SLUG}/si/x`)).status).toBe(404);
  });
});

describe("review fixes", () => {
  it("ignores a malformed or mismatched _release.json instead of failing every page", async () => {
    await env.LIVE.put("result-broken-si/v1/_release.json", "{not json");
    await env.LIVE.put("result-broken-si/v1/a.csv", "a\n");
    // A release that names another slug must not serve that slug's files from this address.
    await env.LIVE.put("result-mismatch/v2/_release.json", JSON.stringify({ schema: "afh-publications-release/1", slug: SLUG, version: 1, site: "live", released: "2026-12-05T10:00:00Z", files: [{ path: "data/barriers.csv", size: 1, sha256: "x", type: "text/csv" }] }));
    expect((await get(`${LIVE}/`)).status).toBe(200);
    expect((await get(`${LIVE}/${SLUG}/`)).status).toBe(200);
    expect((await get(`${LIVE}/result-broken-si/si/v1/a.csv`)).status).toBe(404);
    expect((await get(`${LIVE}/result-mismatch/si/v2/data/barriers.csv`)).status).toBe(404);
    // A live release on the staging host (or the reverse) is ignored too.
    await env.STAGING.put("result-wrong-site/v1/_release.json", JSON.stringify({ schema: "afh-publications-release/1", slug: "result-wrong-site", version: 1, site: "live", released: "2026-12-05T10:00:00Z", files: [] }));
    expect((await get(`${STAGING}/result-wrong-site/si/v1/`)).status).toBe(404);
  });

  it("links only to safe schemes and encodes file names", async () => {
    details["method-reaction-channel-sampling"] = {
      publication: { ...(details["method-reaction-channel-sampling"] as { publication: object }).publication, linkedAssets: [{ type: "Code", url: "javascript:alert(1)", name: "evil" }] },
    };
    const body = await (await get(`${LIVE}/${SLUG}/`)).text();
    expect(body).not.toContain("javascript:");
    expect(body).toContain('<a href="#">evil</a>');
    await env.LIVE.put("result-odd-names/v1/100% done#1.csv", "x\n", { httpMetadata: { contentType: "text/csv; charset=utf-8" } });
    await env.LIVE.put("result-odd-names/v1/_release.json", JSON.stringify({ schema: "afh-publications-release/1", slug: "result-odd-names", version: 1, site: "live", released: "2026-12-05T10:00:00Z", entry: null, files: [{ path: "100% done#1.csv", size: 2, sha256: "0".repeat(64), type: "text/csv; charset=utf-8" }] }));
    const listing = await (await get(`${LIVE}/result-odd-names/si/v1/`)).text();
    expect(listing).toContain('href="/result-odd-names/si/v1/100%25%20done%231.csv"');
    expect((await get(`${LIVE}/result-odd-names/si/v1/100%25%20done%231.csv`)).status).toBe(200);
  });

  it("answers conditional and range requests by the book", async () => {
    const url = `${LIVE}/${SLUG}/si/v1/data/barriers.csv`;
    const etag = (await get(url)).headers.get("etag")!;
    expect((await get(url, { headers: { "if-none-match": etag } })).status).toBe(304);
    expect((await get(url, { headers: { "if-match": '"nope"' } })).status).toBe(412);
    const suffix = await get(url, { headers: { range: "bytes=-5" } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe("35.4\n");
    expect((await get(url, { headers: { range: "bytes=9999-" } })).status).toBe(416);
    const several = await get(url, { headers: { range: "bytes=0-1,4-5" } });
    expect(several.status).toBe(200); // several ranges: the whole file, as RFC 9110 allows
    const head = await get(`${LIVE}/${SLUG}/`, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("doesn't claim a version is unreleased when The Stacks' record for the post is missing", async () => {
    delete details["method-reaction-channel-sampling"];
    const body = await (await get(`${LIVE}/${SLUG}/`)).text();
    expect(body).not.toContain("not yet released on The Stacks");
    expect(body).toContain("For version 1 of the publication.");
  });

  it("lists a published post with SI here that the org listing leaves out, and labels SI by the post's links", async () => {
    const slug = "linus-electronic-structure-program";
    await release(env.LIVE, slug, 1, "live");
    await release(env.LIVE, slug, 2, "live", { feature: "figure-tour.html" });
    await release(env.LIVE, "linus-draft-not-public", 1, "live");
    details[slug] = {
      publication: {
        slug, title: "linus: a fast electronic structure program", subtitle: "Faster on CPUs and GPUs.", abstract: "A program.",
        doi: "10.82153/zqeh-s710", createdAt: "2026-12-07T22:17:11.867Z", state: "PUBLISHED", versionNumber: 1,
        tags: ["Resource", "Rust"], contributors: [ada], orgs: [], license: "CC BY",
        versions: [{ versionNumber: 1, doi: "10.82153/zqeh-s710.1", createdAt: "2026-12-07T22:17:11.867Z", versionDesc: "" }],
        body: `See [the SI](https://publications.afh.org/${slug}/v2/index.html) and [timings](https://publications.afh.org/${slug}/si/v2/gpu-timings-runs.html).`,
      },
    };
    const home = await (await get(`${LIVE}/`)).text();
    const featured = home.slice(home.indexOf("Latest publication"), home.indexOf("Latest publication") + 2000);
    expect(featured).toContain("linus: a fast electronic structure program");
    expect(home).not.toMatch(/class="chip k-resource none-yet"/);
    expect(home).not.toContain("linus-draft-not-public");

    const page = await (await get(`${LIVE}/${slug}/`)).text();
    expect(page).not.toContain("isn't public on The Stacks yet");
    expect(page).toContain("Linked from version 1 of the publication");
    expect(page).toContain("Not linked from the publication, which links to SI version 2.");
    expect(page).not.toContain("not yet released on The Stacks");
  });
});

describe("machine-readable", () => {
  it("serves index.json, the feed and the sitemap", async () => {
    const index = (await (await get(`${LIVE}/index.json`)).json()) as { publications: { slug: string; si: { url: string; feature: string | null }[] }[] };
    const pub = index.publications.find((p) => p.slug === SLUG)!;
    expect(pub.si[0].url).toBe(`${LIVE}/${SLUG}/si/v1/`);
    expect(pub.si[0].feature).toBe(`${LIVE}/${SLUG}/si/v1/figure-tour.html`);
    const feed = await (await get(`${LIVE}/feed.xml`)).text();
    expect(feed).toContain("<feed");
    expect(feed).toContain("https://doi.org/10.82153/jkzg-3q44");
    expect(await (await get(`${LIVE}/sitemap.xml`)).text()).toContain(`${LIVE}/${SLUG}/`);
    expect(await (await get(`${LIVE}/robots.txt`)).text()).toContain("Sitemap:");
    expect((await get(`${LIVE}/_static/fonts/source-serif-4.woff2`)).status).toBe(200);
  });
});
