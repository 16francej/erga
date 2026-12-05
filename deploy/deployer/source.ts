// Shared GitHub and GHCR registry protocol helpers (no Effect, no Node): Cloudflare's deployer (worker.ts) and the
// Effect-based AWS/CLI readers (github.ts, registry.ts) share one source of truth for URLs, manifests and bundle hashes.

import type { Spec } from "./spec";

/** Bytes as hex, in lower case. */
export const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The deployer's code in a release (deploy/release.ts): one module, which a deploy gives the instance's deployer. */
export const DEPLOYER_MODULE = "deployer/worker.js";

const GHCR = "https://ghcr.io";
export const RELEASE_TYPE = "application/vnd.erga.release.v1+json";
export const MAX_BYTES = 100_000_000;
export const MANIFEST_ACCEPT = "application/vnd.oci.image.manifest.v1+json";
export const DEPLOYER_AGENT = "erga-deployer";

export type RepoBranch = Pick<Spec, "repo" | "branch">;
export type ReleaseState = "released" | "none" | "refused";
export interface ReleaseLayer {
  mediaType: string;
  digest: string;
  size: number;
}

export const packageOf = (s: RepoBranch) => `${s.repo.slice(11).toLowerCase()}${s.branch == "verify" ? "-verify" : ""}`;
export const releaseAddress = (s: RepoBranch, sha: string) => `ghcr.io/${packageOf(s)}:${sha}`;
export const githubUrl = (s: RepoBranch, what: "refs" | "commits") =>
  `https://${s.repo}${what == "refs" ? ".git/info/refs?service=git-upload-pack" : `/commits/${s.branch}.atom`}`;
export const ghcrUrl = (name: string, what: "token" | "manifest" | "blob", ref = "") =>
  what == "token"
    ? `${GHCR}/token?service=ghcr.io&scope=repository:${name}:pull`
    : `${GHCR}/v2/${name}/${what == "manifest" ? "manifests" : "blobs"}/${ref}`;

export function releaseLayer(m: unknown): ReleaseLayer | null {
  const a = (m as { layers?: unknown } | null)?.layers;
  const l = Array.isArray(a) && a.length == 1 ? (a[0] as Record<string, unknown> | null) : null;
  const s = l?.size as number;
  return l?.mediaType == RELEASE_TYPE &&
    typeof l.digest == "string" &&
    /^sha256:[0-9a-f]{64}$/.test(l.digest) &&
    Number.isInteger(s) &&
    s > 0 &&
    s <= MAX_BYTES
    ? (l as unknown as ReleaseLayer)
    : null;
}

export const sha256Hex = async (bytes: Uint8Array) => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));
