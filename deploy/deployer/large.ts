// A release's shared parts that are too large for the static files (an engine: Cloudflare takes no static file over
// 25 MiB). They are not among the release's static files, and the release's bundle does not carry their bytes. The
// release lists them (`large`), and the instance's blob store holds each one under the sha-256 of its bytes, where
// the server finds it by the address of its exact build (server/pages/assets.ts: the static files first, then the
// store). A shared part's bytes are the repository's own file, as written (templates/shared/<path>): a machine that
// deploys reads them from its clone, and puts each file that the bucket lacks there (cloudflare.ts, uploadLarge). The
// deployer in the cloud has no bytes and no way into the bucket: it deploys a release only when the instance serves
// each of its large files already (worker.ts).
//
// Plain TypeScript, as worker-form.ts: no Effect.

/** The largest static file: Cloudflare's limit for one. */
export const STATIC_MAX = 25 * 1024 * 1024;

/** One large shared part of a release. */
export interface LargeFile {
  /** The address of its exact build: /_erga/shared/<sha-256>/<name>. */
  path: string;
  /** The sha-256 of its bytes, in hex: its name in the blob store. */
  sha256: string;
  size: number;
  /** Where its bytes are in the repository, as written: templates/shared/<path>. */
  source: string;
  /** Its bytes, on a machine that read them from its clone. */
  bytes?: Uint8Array;
}

/** The sha-256 that a static file's path names, when it is a shared part's exact build ("_erga/shared/<sha-256>/<name>"), or null. */
export const largeHash = (path: string) => /^\/?_erga\/shared\/([0-9a-f]{64})\/(?!\.{1,2}$)[^/]+$/.exec(path)?.[1] ?? null;

/** A blob's key in the instance's bucket (worker/blobs.ts). */
export const blobKey = (sha256: string) => `blobs/${sha256}`;

/** A size for a person: "28.4 MB". */
export const megabytes = (size: number) => `${(size / 1e6).toFixed(1)} MB`;
