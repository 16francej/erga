// How the local bridge gets onto a machine: the server's addresses that give it out, the installer, and the launcher
// that the installer writes. The server serves them (server/pages/bridge.ts); the bridge's updater uses the same
// addresses (bridge/core/updater.ts).
//
// On disk, under ~/.erga (ERGA_HOME):
//   bridge/               the program: only the installer and the updater write here
//     erga-bridge         the launcher, with a link in ~/.local/bin
//     origin              the one server this install updates from
//     versions/<v>/bridge.js, current -> versions/<v>, previous -> versions/<v>
//   state/                what the running bridge remembers (bridge/core/auth.ts)
//   docs/                 the person's documents (bridge/core/yjs-sync.ts)

/** GET: the newest version and its SHA-256. */
export const BRIDGE_LATEST = "/bridge/latest.json";
/** GET: the program, one JavaScript file. */
export const BRIDGE_BUNDLE = "/bridge/bridge.js";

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
 * The installer that the server at `origin` gives out: it downloads the newest version from that server, checks its
 * SHA-256, and puts the command on PATH by a link in ~/.local/bin. It changes no file of the shell.
 */
export const installerScript = (origin: string): string => `#!/bin/sh
set -eu
ORIGIN=${JSON.stringify(origin)}
HOME_DIR="\${ERGA_HOME:-$HOME/.erga}"
DIR="$HOME_DIR/bridge"
BIN="$HOME/.local/bin"

if ! command -v bun >/dev/null 2>&1 && [ ! -x "$HOME/.bun/bin/bun" ]; then
  echo "erga-bridge needs Bun. Install it (https://bun.sh), then run this again." >&2
  exit 1
fi

LATEST=$(curl -fsSL "$ORIGIN${BRIDGE_LATEST}")
VERSION=$(printf '%s' "$LATEST" | sed -n 's/.*"version":"\\([A-Za-z0-9._-]*\\)".*/\\1/p')
SHA=$(printf '%s' "$LATEST" | sed -n 's/.*"sha256":"\\([0-9a-f]*\\)".*/\\1/p')
if [ -z "$VERSION" ] || [ -z "$SHA" ]; then
  echo "$ORIGIN${BRIDGE_LATEST} names no version." >&2
  exit 1
fi

VERSION_DIR="$DIR/versions/$VERSION"
mkdir -p "$VERSION_DIR" "$BIN"
chmod 700 "$HOME_DIR"
TMP="$VERSION_DIR/bridge.js.$$"
curl -fsSL "$ORIGIN${BRIDGE_BUNDLE}" -o "$TMP"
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
printf '%s\\n' "$ORIGIN" > "$DIR/origin"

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
