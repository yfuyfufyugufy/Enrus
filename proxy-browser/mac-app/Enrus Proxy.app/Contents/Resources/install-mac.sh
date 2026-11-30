#!/bin/bash
# Enrus proxy-browser — Mac install (also used by the "Enrus Proxy" app).
# Downloads the proxy to ~/enrus-proxy, gets Node.js if you don't have it,
# installs everything, and makes the proxy start automatically when you log
# in (and restart if it ever crashes).
#
#   Easiest:  open the "Enrus Proxy" app (no Terminal needed)
#   Terminal: curl -fsSL https://raw.githubusercontent.com/yfuyfufyugufy/Enrus/main/proxy-browser/install-mac.sh | bash
#   Remove:   bash ~/enrus-proxy/uninstall-mac.sh
set -e

DIR="$HOME/enrus-proxy"
LABEL="com.enrus.proxy-browser"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO_TARBALL="${ENRUS_REPO_TARBALL:-https://github.com/yfuyfufyugufy/Enrus/archive/refs/heads/main.tar.gz}"
NODE_DIST="${ENRUS_NODE_DIST:-https://nodejs.org/dist/latest-v22.x}"
NODE_OS="${ENRUS_NODE_OS:-darwin}"
PORT=3000

# Apps opened from Finder get a very short PATH — add the usual places Node lives.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

# GUI=1 (set by the app): show Mac pop-ups instead of only printing.
notify() {
  printf '\n\033[1m%s\033[0m\n' "$1"
  if [ "$GUI" = "1" ]; then
    osascript -e "display notification \"$1\" with title \"Enrus Proxy\"" >/dev/null 2>&1 || true
  fi
}
finish() { # finish "ok"|"fail" "message"
  printf '\n%s\n' "$2"
  if [ "$GUI" = "1" ]; then
    local icon="note"; [ "$1" = "fail" ] && icon="caution"
    osascript -e "display dialog \"$2\" with title \"Enrus Proxy\" buttons {\"OK\"} default button 1 with icon $icon" >/dev/null 2>&1 || true
  fi
}
trap 'code=$?; if [ $code -ne 0 ] && [ -z "$FINISHED" ]; then finish fail "Something went wrong while installing (error $code). Details are in $DIR/install.log"; fi' EXIT

mkdir -p "$DIR"
TMP="$(mktemp -d)"
cleanup_tmp() { rm -rf "$TMP"; }

# 1. Node.js — use yours if it's new enough, otherwise download a private copy
NODE_BIN=""
if command -v node >/dev/null 2>&1; then
  MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "$MAJOR" -ge 20 ] && NODE_BIN="$(command -v node)"
fi
if [ -z "$NODE_BIN" ] && [ -x "$DIR/node/bin/node" ]; then
  NODE_BIN="$DIR/node/bin/node"
fi
if [ -z "$NODE_BIN" ]; then
  notify "Downloading Node.js (one time, about 50 MB)…"
  case "$(uname -m)" in
    arm64|aarch64) ARCH="arm64" ;;
    *) ARCH="x64" ;;
  esac
  LINE="$(curl -fsSL "$NODE_DIST/SHASUMS256.txt" | grep " node-v[0-9.]*-$NODE_OS-$ARCH.tar.gz$" | head -1)"
  SUM="${LINE%% *}"
  FILE="${LINE##* }"
  if [ -z "$FILE" ] || [ -z "$SUM" ]; then
    FINISHED=1; finish fail "Couldn't find a Node.js download for this Mac. Install it from nodejs.org, then open this again."; exit 1
  fi
  curl -fsSL "$NODE_DIST/$FILE" -o "$TMP/$FILE"
  GOT="$( (shasum -a 256 "$TMP/$FILE" 2>/dev/null || sha256sum "$TMP/$FILE") | cut -d' ' -f1)"
  if [ "$GOT" != "$SUM" ]; then
    FINISHED=1; finish fail "The Node.js download didn't match its checksum, so it wasn't used. Try again later."; exit 1
  fi
  rm -rf "$DIR/node" && mkdir -p "$DIR/node"
  tar xzf "$TMP/$FILE" -C "$DIR/node" --strip-components 1
  NODE_BIN="$DIR/node/bin/node"
fi
NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="$NODE_DIR:$PATH"
# run npm through node directly, so it works even without an "npm" command
NPM_CLI="$NODE_DIR/../lib/node_modules/npm/bin/npm-cli.js"
npm_run() {
  if [ -f "$NPM_CLI" ]; then "$NODE_BIN" "$NPM_CLI" "$@"; else npm "$@"; fi
}

# 2. Download the proxy
notify "Downloading the Enrus proxy…"
curl -fsSL "$REPO_TARBALL" | tar xz -C "$TMP"
SRC="$(ls -d "$TMP"/*/proxy-browser 2>/dev/null | head -1)"
if [ -z "$SRC" ] || [ ! -f "$SRC/server.js" ]; then
  FINISHED=1; finish fail "Couldn't find the proxy in the download."; exit 1
fi
if [ -f "$DIR/server.js" ] && ! cmp -s "$DIR/server.js" "$SRC/server.js"; then
  cp "$DIR/server.js" "$DIR/server.js.backup"
fi
# copy the proxy files (not the app/zip, not your node copy)
for f in package.json server.js rewriter.js README.txt install-mac.sh uninstall-mac.sh; do
  [ -f "$SRC/$f" ] && cp "$SRC/$f" "$DIR/$f"
done
rm -rf "$DIR/public" && cp -R "$SRC/public" "$DIR/public"
chmod +x "$DIR"/*.sh 2>/dev/null || true
cleanup_tmp

# 3. Install packages
notify "Installing…"
cd "$DIR"
npm_run install --omit=dev --no-audit --no-fund --loglevel=error

# 4. Start automatically at login
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$DIR/server.js</string>
  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key><string>$PORT</string>
    <key>PATH</key><string>$NODE_DIR:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/proxy.log</string>
  <key>StandardErrorPath</key><string>$DIR/proxy.log</string>
</dict>
</plist>
EOF
launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || true
sleep 1
launchctl bootstrap "gui/$(id -u)" "$PLIST"

# 5. Check
for i in $(seq 1 15); do
  if curl -fs "http://localhost:$PORT/__info" >/dev/null 2>&1; then
    FINISHED=1
    finish ok "✅ Done! The Enrus proxy is running and will start by itself every time you log in. Go back to Enrus and open the browser."
    exit 0
  fi
  sleep 1
done

FINISHED=1
finish fail "It installed, but the proxy didn't start. The reason is in $DIR/proxy.log (if it says the port is in use, something else is already using port $PORT)."
exit 1
