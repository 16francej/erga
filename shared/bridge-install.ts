// How the local bridge gets onto a machine: public GitHub Releases (when an instance tracks a GitHub repository,
// keeping the instance 100% behind Cloudflare Access with no /bridge bypass) or the server's own /bridge/* addresses
// (local development and tests). Both verify SHA-256 before installing or updating (bridge/core/updater.ts).
//
// On disk, under ~/.erga (ERGA_HOME):
//   bridge/               the program: only the installer and the updater write here
//     erga-bridge         the launcher, with a link in ~/.local/bin
//     origin              the one HTTPS release source (GitHub Releases URL or server origin) this install updates from
//     versions/<v>/bridge.js, current -> versions/<v>, previous -> versions/<v>
//   state/                what the running bridge remembers (bridge/core/auth.ts)
//   docs/                 the person's documents (bridge/core/yjs-sync.ts)

/** GET on an Erga server: the newest version and its SHA-256. */
export const BRIDGE_LATEST = "/bridge/latest.json";
/** GET on an Erga server: the program, one JavaScript file. */
export const BRIDGE_BUNDLE = "/bridge/bridge.js";
/** Floating GitHub Releases tag carrying public install.sh, latest.json, and bridge.js assets. */
export const BRIDGE_RELEASE_TAG = "bridge-latest";

/** Public GitHub Releases download base URL for a `githubSlug` ("owner/repo"), with no trailing slash. */
export const bridgeReleaseBase = (githubSlug: string): string => `https://github.com/${githubSlug}/releases/download/${BRIDGE_RELEASE_TAG}`;

/**
 * The installer URL to show users and agents: public GitHub Releases when the server tracks a GitHub repository
 * (`githubSlug`: "owner/repo"), else `${origin}/bridge/install.sh` (local development and tests).
 */
export const bridgeInstallUrl = (origin: string, githubSlug: string | null | undefined): string =>
  githubSlug ? `${bridgeReleaseBase(githubSlug)}/install.sh` : `${origin.replace(/\/+$/, "")}/bridge/install.sh`;

/**
 * Resolves a bridge release asset ("install.sh" | "latest.json" | "bridge.js") under `source`:
 * - a release download base URL with a path (e.g. GitHub Releases) -> `${source}/${file}`
 * - a bare server origin (e.g. `http://127.0.0.1:4400` or `https://erga.example.com`) -> `${origin}/bridge/${file}`
 */
export function bridgeAssetUrl(source: string, file: "install.sh" | "latest.json" | "bridge.js"): string {
  const clean = source.replace(/\/+$/, "");
  const u = new URL(clean);
  if (u.pathname && u.pathname != "/") return `${clean}/${file}`;
  return `${u.origin}/bridge/${file}`;
}

/**
 * The launcher, ~/.erga/bridge/erga-bridge: it runs the current version with Bun. A new version that stops in its first
 * 5 seconds, before it marked itself healthy, goes back to the previous version, one time.
 */
export const launcherScript = (): string => `#!/bin/sh
set -eu
DIR="\${ERGA_HOME:-$HOME/.erga}/bridge"
CUR="$DIR/current"
PREV="$DIR/previous"
BUN_BIN="\${ERGA_BUN_BIN:-$(command -v bun 2>/dev/null || echo "$HOME/.bun/bin/bun")}"
if [ ! -x "$BUN_BIN" ]; then
  echo "erga-bridge needs Bun: https://bun.sh" >&2
  exit 1
fi
START=$(date +%s)
set +e
"$BUN_BIN" "$CUR/bridge.js" "$@"
CODE=$?
set -e
ELAPSED=$(( $(date +%s) - START ))
if [ "$CODE" -ne 0 ] && [ "$ELAPSED" -lt 5 ] && [ ! -f "$CUR/.healthy" ] && [ -e "$PREV/bridge.js" ]; then
  TARGET=$(readlink "$PREV" || echo "$PREV")
  ln -sfn "$TARGET" "$CUR"
  exec "$BUN_BIN" "$CUR/bridge.js" "$@"
fi
exit "$CODE"
`;

/**
 * The installer for `source` (a GitHub Releases download base URL, or an Erga server origin): it downloads the newest
 * version, verifies its SHA-256, records `source` in ~/.erga/bridge/origin, and puts `erga-bridge` on PATH via
 * ~/.local/bin. It changes no shell config file.
 */
export const installerScript = (source: string): string => {
  const pinned = source.replace(/\/+$/, "");
  const latestUrl = bridgeAssetUrl(pinned, "latest.json");
  const bundleUrl = bridgeAssetUrl(pinned, "bridge.js");
  return `#!/bin/sh
set -eu
SOURCE=${JSON.stringify(pinned)}
LATEST_URL=${JSON.stringify(latestUrl)}
BUNDLE_URL=${JSON.stringify(bundleUrl)}
HOME_DIR="\${ERGA_HOME:-$HOME/.erga}"
DIR="$HOME_DIR/bridge"
BIN="$HOME/.local/bin"

if ! command -v bun >/dev/null 2>&1 && [ ! -x "$HOME/.bun/bin/bun" ]; then
  echo "erga-bridge needs Bun. Install it (https://bun.sh), then run this again." >&2
  exit 1
fi

LATEST=$(curl -fsSL "$LATEST_URL")
VERSION=$(printf '%s' "$LATEST" | sed -n 's/.*"version" *: *"\\([A-Za-z0-9._-]*\\)".*/\\1/p')
SHA=$(printf '%s' "$LATEST" | sed -n 's/.*"sha256" *: *"\\([0-9a-f]*\\)".*/\\1/p')
if [ -z "$VERSION" ] || [ -z "$SHA" ]; then
  echo "$LATEST_URL names no version." >&2
  exit 1
fi

VERSION_DIR="$DIR/versions/$VERSION"
mkdir -p "$VERSION_DIR" "$BIN"
chmod 700 "$HOME_DIR"
TMP="$VERSION_DIR/bridge.js.$$"
curl -fsSL "$BUNDLE_URL" -o "$TMP"
if command -v shasum >/dev/null 2>&1; then
  GOT=$(shasum -a 256 "$TMP" | awk '{print $1}')
else
  GOT=$(sha256sum "$TMP" | awk '{print $1}')
fi
if [ "$GOT" != "$SHA" ]; then
  rm -f "$TMP"
  echo "The download's SHA-256 is $GOT, not $SHA. Nothing was installed." >&2
  exit 1
fi
mv "$TMP" "$VERSION_DIR/bridge.js"
ln -sfn "$VERSION_DIR" "$DIR/current"
printf '%s\\n' "$SOURCE" > "$DIR/origin"

cat <<'LAUNCHER' > "$DIR/erga-bridge"
${launcherScript()}LAUNCHER
chmod 755 "$DIR/erga-bridge"
ln -sf "$DIR/erga-bridge" "$BIN/erga-bridge"

echo "Installed erga-bridge $VERSION"
case ":$PATH:" in
  *":$BIN:"*) echo "Run: erga-bridge connect <document-url>" ;;
  *) echo "$BIN is not on your PATH. Run: $BIN/erga-bridge connect <document-url>" ;;
esac
`;
};
