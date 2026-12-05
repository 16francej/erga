// Bridge auto-updater: pure turn-safe state machine (`updateStep`) + thin IO owner.
// Security invariant: it downloads an update only from the one server that the
// installer recorded in ~/.erga/bridge/origin (HTTPS required except localhost),
// and verifies its SHA-256 before it atomically flips ~/.erga/bridge/current. The
// launcher (shared/bridge-install.ts) goes back to `previous` when a new version
// stops in its first 5 seconds.
// Turn safety: if any ACP turn is active when a verified bundle swaps, enters
// `pending_restart` and restarts only once `turn_idle` arrives.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { BRIDGE_BUNDLE, BRIDGE_LATEST, bridgeAssetUrl } from "../../shared/bridge-install.ts";
import { ergaHome } from "./auth.ts";

/** Current bridge version stamped into the bundle at build time (or "dev" when run from source). */
export const BRIDGE_VERSION: string =
  typeof process != "undefined" && process.env.ERGA_BRIDGE_VERSION ? process.env.ERGA_BRIDGE_VERSION : "dev";

/** The newest version on the server: what /bridge/latest.json and the server's update offer say. */
export interface UpdateManifest {
  readonly version: string;
  readonly sha256: string;
}

export type UpdateState =
  | { readonly at: "idle"; readonly version: string }
  | { readonly at: "checking"; readonly version: string }
  | { readonly at: "downloading"; readonly version: string; readonly target: UpdateManifest }
  | { readonly at: "pending_restart"; readonly version: string; readonly nextVersion: string; readonly bundlePath: string }
  | { readonly at: "ready"; readonly version: string; readonly nextVersion: string; readonly bundlePath: string }
  | { readonly at: "error"; readonly version: string; readonly message: string };

export type UpdateEvent =
  | { readonly on: "check" }
  | { readonly on: "manifest"; readonly manifest: UpdateManifest }
  | { readonly on: "up_to_date" }
  | { readonly on: "swapped"; readonly nextVersion: string; readonly bundlePath: string; readonly busy?: boolean }
  | { readonly on: "turn_idle" }
  | { readonly on: "fail"; readonly message: string };

export type UpdateEffect =
  | { readonly do: "fetch_manifest" }
  | { readonly do: "download_and_swap"; readonly manifest: UpdateManifest }
  | { readonly do: "restart"; readonly nextVersion: string };

/** Pure state transition for turn-safe bridge auto-updates. */
export function updateStep(state: UpdateState, ev: UpdateEvent): { state: UpdateState; effects: UpdateEffect[] } {
  if (state.at == "ready") return { state, effects: [] };
  switch (ev.on) {
    case "check":
      if (state.at == "checking" || state.at == "downloading" || state.at == "pending_restart") return { state, effects: [] };
      return { state: { at: "checking", version: state.version }, effects: [{ do: "fetch_manifest" }] };
    case "manifest":
      if (state.at == "downloading") return { state, effects: [] };
      if (ev.manifest.version == state.version || !ev.manifest.version || !ev.manifest.sha256) {
        return state.at == "pending_restart" ? { state, effects: [] } : { state: { at: "idle", version: state.version }, effects: [] };
      }
      if (state.at == "pending_restart" && state.nextVersion == ev.manifest.version) {
        return { state, effects: [] };
      }
      return {
        state: { at: "downloading", version: state.version, target: ev.manifest },
        effects: [{ do: "download_and_swap", manifest: ev.manifest }],
      };
    case "up_to_date":
      return state.at == "pending_restart" ? { state, effects: [] } : { state: { at: "idle", version: state.version }, effects: [] };
    case "swapped":
      if (ev.busy) {
        return {
          state: { at: "pending_restart", version: state.version, nextVersion: ev.nextVersion, bundlePath: ev.bundlePath },
          effects: [],
        };
      }
      return {
        state: { at: "ready", version: state.version, nextVersion: ev.nextVersion, bundlePath: ev.bundlePath },
        effects: [{ do: "restart", nextVersion: ev.nextVersion }],
      };
    case "turn_idle":
      if (state.at != "pending_restart") return { state, effects: [] };
      return {
        state: { at: "ready", version: state.version, nextVersion: state.nextVersion, bundlePath: state.bundlePath },
        effects: [{ do: "restart", nextVersion: state.nextVersion }],
      };
    case "fail":
      return state.at == "pending_restart"
        ? { state, effects: [] }
        : { state: { at: "error", version: state.version, message: ev.message }, effects: [] };
  }
}

/** ~/.erga/bridge: the program. Only the installer and this updater write here. */
export function bridgeDir(home = ergaHome()): string {
  return join(home, "bridge");
}

const originPath = (home: string) => join(bridgeDir(home), "origin");

/** Normalizes a pinned update source (a GitHub Releases download base URL or a server origin) with no trailing slash or query. */
export function normalizeUpdateSource(raw: string): string {
  const u = new URL(raw);
  const path = u.pathname.replace(/\/+$/, "");
  return path && path != "/" ? `${u.origin}${path}` : u.origin;
}

/** The one release source this install updates from (~/.erga/bridge/origin, which the installer writes); null: not installed. */
export function readPinnedOrigin(home = ergaHome()): string | null {
  try {
    return normalizeUpdateSource(readFileSync(originPath(home), "utf8").trim());
  } catch {
    return null;
  }
}

/** Records the release source this install updates from, as the installer does. */
export function writePinnedOrigin(source: string, home = ergaHome()): void {
  mkdirSync(bridgeDir(home), { recursive: true, mode: 0o700 });
  writeFileSync(originPath(home), `${normalizeUpdateSource(source)}\n`);
}

const isLocalHost = (host: string) => host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]";

/** `path` on the pinned release source. Refuses non-HTTPS sources, except localhost (development, tests). */
export function pinnedUrl(pinnedOrigin: string, path: string): string {
  const clean = normalizeUpdateSource(pinnedOrigin);
  const pinned = new URL(clean);
  if (pinned.protocol != "https:" && !(pinned.protocol == "http:" && isLocalHost(pinned.hostname))) {
    throw new Error(`Refusing non-HTTPS update origin "${pinned.origin}".`);
  }
  if (path == BRIDGE_LATEST) return bridgeAssetUrl(clean, "latest.json");
  if (path == BRIDGE_BUNDLE) return bridgeAssetUrl(clean, "bridge.js");
  return pinned.origin + path;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Atomically replaces symlink `linkPath` -> `target` via temp link + rename. */
function atomicSymlink(target: string, linkPath: string): void {
  mkdirSync(dirname(linkPath), { recursive: true, mode: 0o700 });
  const tmp = `${linkPath}.${process.pid}.${Date.now()}.tmp`;
  rmSync(tmp, { force: true });
  symlinkSync(target, tmp);
  renameSync(tmp, linkPath);
}

/** Fetches the latest bridge manifest from `pinnedOrigin`. */
export async function fetchUpdateManifest(pinnedOrigin: string): Promise<UpdateManifest> {
  const res = await fetch(pinnedUrl(pinnedOrigin, BRIDGE_LATEST), { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Update manifest failed (${res.status})`);
  const data = (await res.json()) as Partial<UpdateManifest>;
  if (!data.version || !data.sha256) throw new Error("Incomplete bridge update manifest.");
  return { version: data.version, sha256: data.sha256 };
}

/** Downloads the bridge from `pinnedOrigin`, verifies SHA-256 against `manifest`, and flips `previous`/`current` symlinks. */
export async function downloadAndSwap(
  pinnedOrigin: string,
  manifest: UpdateManifest,
  home = ergaHome()
): Promise<{ version: string; bundlePath: string }> {
  const safeVer = manifest.version.replace(/[^a-zA-Z0-9._-]+/g, "_");
  if (!safeVer || safeVer == "." || safeVer == "..") throw new Error("Invalid bridge update version.");
  const rt = bridgeDir(home);
  const versionsRoot = resolve(join(rt, "versions"));
  const relDir = join(versionsRoot, safeVer);
  if (!resolve(relDir).startsWith(`${versionsRoot}${sep}`)) throw new Error("Invalid bridge update version.");
  const res = await fetch(pinnedUrl(pinnedOrigin, BRIDGE_BUNDLE), { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Bridge download failed (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const actual = sha256Hex(bytes);
  if (actual.toLowerCase() != manifest.sha256.toLowerCase()) {
    throw new Error(`SHA-256 mismatch for bridge ${safeVer}: expected ${manifest.sha256}, got ${actual}.`);
  }

  mkdirSync(relDir, { recursive: true, mode: 0o700 });
  const bundlePath = join(relDir, "bridge.js");
  const tmpFile = `${bundlePath}.${process.pid}.tmp`;
  writeFileSync(tmpFile, bytes);
  renameSync(tmpFile, bundlePath);

  const currentLink = join(rt, "current");
  const prevLink = join(rt, "previous");
  if (existsSync(currentLink)) {
    try {
      const oldTarget = lstatSync(currentLink).isSymbolicLink() ? readlinkSync(currentLink) : currentLink;
      if (oldTarget && oldTarget != relDir) atomicSymlink(oldTarget, prevLink);
    } catch {
      /* best effort */
    }
  }
  rmSync(join(relDir, ".healthy"), { force: true });
  atomicSymlink(relDir, currentLink);
  return { version: safeVer, bundlePath };
}

/** Marks the currently running installed release healthy (suppresses rollback after startup succeeds). */
export function markCurrentHealthy(home = ergaHome()): void {
  const cur = join(bridgeDir(home), "current");
  if (!existsSync(cur)) return;
  try {
    writeFileSync(join(cur, ".healthy"), `${Date.now()}\n`);
  } catch {
    /* ignore */
  }
}
