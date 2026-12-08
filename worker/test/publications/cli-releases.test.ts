// The contract between `afh-publish si push` and the site: releases written by the real CLI
// (test/fixtures/si-bucket.json, from scripts/make_si_fixture.py) are served and linked.
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bucket from "../fixtures/si-bucket.json";
import worker, { resetCatalog } from "../../src/publications/index";

const LIVE = "https://publications.afh.org";
const realFetch = globalThis.fetch;

const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const get = (path: string, init?: RequestInit) => worker.fetch(new Request(LIVE + path, init), env);

beforeAll(async () => {
  for (const [key, obj] of Object.entries(bucket as Record<string, { content_type: string; data: string }>)) {
    await env.LIVE.put(key, fromB64(obj.data), { httpMetadata: { contentType: obj.content_type } });
  }
  // The Stacks lists one post, which the small SI covers.
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/orgs/")) {
      return Response.json({
        items: [{ slug: "observation-fixture-other", title: "Other", subtitle: null, abstract: null, doi: null, createdAt: "2026-12-05T00:00:00Z", tags: ["Observation"], contributors: [], latestVersionNumber: 1, state: "PUBLISHED", numComments: 0 }],
        pagination: { total: 1, page: 1, perPage: 100 },
      });
    }
    return Response.json({ publication: { versions: [], mediaAssets: [], linkedAssets: [] } });
  }) as typeof fetch;
  resetCatalog();
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

describe("releases written by the CLI", () => {
  it("serves a release that lists its files inline, and its featured page", async () => {
    const page = await get("/result-fixture-small/");
    expect(page.status).toBe(200);
    const body = await page.text();
    expect(body).toContain('<iframe src="/result-fixture-small/si/v1/figure.html" title="Figure"');
    expect(body).toContain('href="/result-fixture-small/si/v1/pages/p0.html">Page 0</a>');
    const csv = await get("/result-fixture-small/si/v1/data/table.csv");
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(await csv.text()).toBe("a,b\n1,2\n");
  });

  it("serves a release whose file list is in _files.jsonl.gz", async () => {
    const release = (await (await get("/result-fixture-large/si/v1/_release.json")).json()) as { files_list?: string; file_count: number };
    expect(release.files_list).toBe("_files.jsonl.gz");
    expect(release.file_count).toBe(8);
    expect((await get("/result-fixture-large/si/v1/pages/p4.html")).status).toBe(200);
    expect((await get("/result-fixture-large/si/v1/_files.jsonl.gz")).status).toBe(200);
    expect(await (await get("/result-fixture-large/si/v1/pages/")).text()).toContain("p3.html");
  });

  it("links the publication the SI covers to the pages it cites", async () => {
    const body = await (await get("/observation-fixture-other/")).text();
    expect(body).toContain("Shared SI, version 1");
    expect(body).toContain('href="/result-fixture-small/si/v1/data/table.csv"');
  });
});
