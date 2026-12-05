// Release tags (vX.Y.Z) and auto-deploy modes (off, releases, commits), pure and small: no Effect, no Node, so both
// Cloudflare's small deployer (worker.ts) and AWS's (github.ts, look.ts, control.ts) share one implementation.

/**
 * What auto-deploy deploys: nothing (off), the repository's newest release tag vX.Y.Z (releases), or the head of the
 * tracked branch (commits). Both come from git's list of the refs: GitHub's API is asked nothing.
 */
export const AUTO_MODES = ["off", "releases", "commits"] as const;
export type AutoMode = (typeof AUTO_MODES)[number];

/** A numbered release tag (vX.Y.Z) and the commit SHA it points to (peeled for annotated tags). */
export interface ReleaseTag {
  tag: string;
  sha: string;
}

/** The repository's newest release tag, with what GitHub's registry has for its commit. */
export interface LatestRelease {
  tag: string;
  sha: string;
  release: "released" | "none" | "refused";
}

/** Strict semver release tag: vX.Y.Z (no prerelease suffix like -rc.1, no build metadata). */
export const SEMVER = /^v(\d+)\.(\d+)\.(\d+)$/;

/** Compares two semver tags: >0 when `a` is newer than `b`, <0 when older, 0 when equal. */
export function compareSemver(a: string, b: string): number {
  const ma = SEMVER.exec(a),
    mb = SEMVER.exec(b);
  if (ma && mb)
    for (let i = 1; i < 4; i++) {
      const d = BigInt(ma[i]) - BigInt(mb[i]);
      if (d) return d > 0n ? 1 : -1;
    }
  return 0;
}

/**
 * Parses git's ref list (`info/refs?service=git-upload-pack` or `git ls-remote`) for `branch`'s head and all strict
 * semver release tags (vX.Y.Z), newest first. Annotated tags have two lines (the tag object, then `^{}` with the
 * commit): the peeled commit wins.
 */
export function parseRefs(refs: string, branch: string): { head: string | null; tags: ReleaseTag[] } {
  let head: string | null = null;
  const byTag = new Map<string, string>();
  const want = `refs/heads/${branch}`;
  for (const line of refs.split("\n")) {
    const ref = /([0-9a-f]{40})[ \t](.+)$/.exec(line.split("\0")[0].trimEnd());
    if (!ref) continue;
    const [, sha, name] = ref;
    if (name == want) head = sha;
    else if (name.startsWith("refs/tags/")) {
      const peeled = name.endsWith("^{}");
      const tag = name.slice(10, peeled ? -3 : undefined);
      if (SEMVER.test(tag) && (peeled || !byTag.has(tag))) byTag.set(tag, sha);
    }
  }
  const tags = [...byTag].map(([tag, sha]) => ({ tag, sha })).sort((a, b) => compareSemver(b.tag, a.tag));
  return { head, tags };
}

/** The newest semver release tag pointing to each commit SHA. */
export function tagBySha(tags: readonly ReleaseTag[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of tags) out.has(t.sha) || out.set(t.sha, t.tag);
  return out;
}

/** Auto-deploy mode from the database's `auto` (0|1) and `auto_mode` ('releases'|'commits') columns. */
export const autoModeOf = (auto: boolean | number | null | undefined, m?: string | null): AutoMode =>
  !auto ? "off" : m == "releases" ? "releases" : "commits";

/** Whether `value` is a valid AutoMode string. */
export const isAutoMode = (value: unknown): value is AutoMode => value == "off" || value == "releases" || value == "commits";

export type AutoPick = { wait: string } | { sha: string; tag: string | null; release: "released" | "none" | "refused" };

/** Selects the auto-deploy target for `mode`, or returns why auto-deploy does nothing. */
export const pickAutoTarget = (
  mode: AutoMode,
  head: string,
  release: "released" | "none" | "refused",
  latest: LatestRelease | null
): AutoPick =>
  mode == "off"
    ? { wait: "Auto-deploy is off." }
    : mode == "releases"
      ? latest
        ? { sha: latest.sha, tag: latest.tag, release: latest.release }
        : { wait: "The repository has no release tag (vX.Y.Z) yet: nothing to deploy." }
      : { sha: head, tag: null, release };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/**
 * Parses GitHub's Atom feed of a branch's commits, newest first. Returns null if an entry cannot be read.
 * Titles are plain text trimmed to 200 characters (whatever shows them escapes them).
 */
export function parseCommitsFeed(feed: string): { sha: string; title: string; at: number }[] | null {
  const out: { sha: string; title: string; at: number }[] = [];
  for (const entry of feed.split("<entry>").slice(1)) {
    const sha = /<id>[^<]*Commit\/([0-9a-f]{40})<\/id>/.exec(entry)?.[1];
    const title = /<title>([^<]*)<\/title>/.exec(entry)?.[1];
    const at = Date.parse(/<updated>([^<]*)<\/updated>/.exec(entry)?.[1] ?? "");
    if (!sha || title == null || Number.isNaN(at)) return null;
    const plain = title.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, d, x, n) => {
      if (!d && !x) return Object.hasOwn(ENTITIES, (n = n.toLowerCase())) ? ENTITIES[n] : all;
      const c = parseInt(d ?? x, d ? 10 : 16);
      return String.fromCodePoint(c > 0 && c <= 0x10ffff ? c : 0xfffd);
    });
    out.push({ sha, title: plain.replace(/\s+/g, " ").trim().slice(0, 200), at });
  }
  return out;
}
