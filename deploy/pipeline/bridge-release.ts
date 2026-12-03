#!/usr/bin/env bun
// Packs the built erga-bridge bundle (.build/manifest.json) into a directory of public GitHub Releases assets:
//   bridge.js    the single-file Bun bundle
//   latest.json  {"version","sha256","size"}
//   install.sh   the SHA-256-verifying installer bound to https://github.com/<owner>/<repo>/releases/download/bridge-latest
//
// Usage: bun deploy/pipeline/bridge-release.ts <owner/repo> <out-dir>

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeReleaseBase, installerScript } from "../../shared/bridge-install.ts";
import { ROOT } from "../root.ts";

export function packBridgeRelease(
  repoSlug: string,
  outDir: string,
  buildDir = join(ROOT, ".build")
): {
  version: string;
  sha256: string;
  size: number;
} {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repoSlug)) throw new Error(`Invalid GitHub repository slug: "${repoSlug}"`);
  const manifestPath = join(buildDir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error(`${manifestPath} missing: run bun run build first.`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    bridge?: { file: string; version: string; sha256: string; size: number };
  };
  const b = manifest.bridge;
  if (!b?.file || !b.version || !b.sha256) throw new Error("manifest.json has no bridge entry.");
  const src = join(buildDir, b.file.replace(/^\/+/, ""));
  if (!existsSync(src)) throw new Error(`Built bridge bundle missing at ${src}.`);

  mkdirSync(outDir, { recursive: true });
  cpSync(src, join(outDir, "bridge.js"));
  writeFileSync(join(outDir, "latest.json"), `${JSON.stringify({ version: b.version, sha256: b.sha256, size: b.size })}\n`);
  writeFileSync(join(outDir, "install.sh"), installerScript(bridgeReleaseBase(repoSlug)), { mode: 0o755 });
  return { version: b.version, sha256: b.sha256, size: b.size };
}

if (import.meta.main) {
  const [repo, outDir] = process.argv.slice(2);
  if (!repo || !outDir) throw new Error("usage: bun deploy/pipeline/bridge-release.ts <owner/repo> <out-dir>");
  const info = packBridgeRelease(repo, outDir);
  console.log(`bridge release ${info.version} (${info.size} bytes, sha256 ${info.sha256.slice(0, 12)}…) -> ${outDir}`);
}
