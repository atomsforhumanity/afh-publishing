// publications.afh.org: the shapes it reads. Releases are written by `afh-publish si push`
// (src/afh_publishing/si.py); publications come from The Stacks' public API
// (https://api.thestacks.org/api/v1/docs).

export interface Env {
  LIVE: R2Bucket;
  STAGING: R2Bucket;
  SITE_URL: string; // https://publications.afh.org
  STAGING_HOST: string; // publications-staging.afh.org
  STACKS_API: string; // https://api.thestacks.org/api/v1
  STACKS_SITE: string; // https://thestacks.org
  STACKS_ORG: string; // atoms-for-humanity
  IMAGE_RESIZE?: string; // non-empty: resize Stacks figures through /cdn-cgi/image/
  REDIRECTS?: import("./redirects").Redirect[]; // old SI addresses routed to this Worker
}

export interface ReleaseFile {
  path: string;
  size: number;
  sha256: string;
  type: string;
  title?: string; // an HTML page's <title>
}

export interface Release {
  schema: string;
  slug: string;
  version: number;
  site: SiteName;
  released: string;
  publisher: string | null;
  tool: string;
  entry: string | null;
  feature?: string | null; // an HTML page shown live on the publication's page
  file_count?: number;
  total_bytes?: number;
  pages?: { path: string; title: string | null }[]; // the pages a reader starts from
  covers?: { slug: string; pages: string[] }[]; // other publications this SI serves
  promoted_from?: { site: string; released: string | null; publisher: string | null };
  // Up to 2,000 files are listed here; bigger versions list theirs in files_list
  // (_files.jsonl.gz), and every object under a sealed version is served.
  files?: ReleaseFile[];
  files_list?: string;
}

/** Another publication's SI that this publication uses: the release and the pages it cites. */
export interface SharedSI {
  release: Release;
  pages: string[];
}

export interface Contributor {
  firstName: string | null;
  lastName: string | null;
  orcid: string | null;
  inByline: boolean;
  priority: number;
  roles?: string[];
}

export interface StacksVersion {
  versionNumber: number;
  doi: string | null;
  createdAt: string;
  versionDesc: string | null;
}

export interface MediaAsset {
  kind: string;
  mimeType: string;
  publicUrl: string;
  width: number | null;
  height: number | null;
}

export interface LinkedAsset {
  type: string;
  url: string;
  name: string | null;
}

/** One publication, merged from the org listing and the publication's own record. */
export interface Publication {
  slug: string;
  title: string;
  subtitle: string | null;
  abstract: string | null;
  doi: string | null;
  createdAt: string;
  kind: string; // Result, Method, Dataset, ... (The Stacks' type, from its first tag)
  topics: string[];
  contributors: Contributor[];
  latestVersion: number;
  versions: StacksVersion[];
  license: string | null;
  image: MediaAsset | null;
  linkedAssets: LinkedAsset[];
  numComments: number;
  stats: Record<string, number> | null;
  detailsKnown: boolean; // false when The Stacks didn't return the post's own record
  siLinks: { slug: string; version: number }[]; // SI here that the post's latest version links to
}

export type SiteName = "live" | "staging";

/** A publication's SI on this site: its released versions, oldest first. */
export interface SI {
  slug: string;
  releases: Release[];
  shared: SharedSI[]; // SI released under another slug that covers this one
}

export interface Catalog {
  publications: Publication[]; // newest first
  si: Map<string, SI>;
  stacksOk: boolean; // false when The Stacks didn't answer and the list may be stale
  builtAt: number;
}
