// Redirects from SI's old homes (e.g. public.afh.org/mepd-channels/) to its release here.
// Each old prefix is routed to this Worker (wrangler.publications.jsonc); anything a rule
// doesn't cover, or excepts, goes on to the old origin untouched.

export interface Redirect {
  from: string; // host and path prefix, ending in "/": "public.afh.org/mepd-channels/"
  to: string; // absolute URL ending in "/": "https://publications.afh.org/<slug>/si/v1/"
  except?: string[]; // paths under `from` that stay where they are, e.g. "stacks/"
}

/** Where a request to an old address should go, or null to leave it alone. The rest of
 * the path and the query string carry over; browsers keep the #fragment themselves. */
export function redirectFor(url: URL, rules: Redirect[]): string | null {
  const here = url.host + url.pathname;
  for (const r of rules) {
    if (here === r.from.replace(/\/$/, "")) return r.to + url.search;
    if (!here.startsWith(r.from)) continue;
    const rest = here.slice(r.from.length);
    // "stacks/" also covers "stacks" itself.
    if (r.except?.some((e) => rest.startsWith(e) || rest === e.replace(/\/$/, ""))) return null;
    return r.to + rest + url.search;
  }
  return null;
}
