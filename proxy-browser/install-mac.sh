#!/bin/bash
# Enrus proxy-browser — one-time Mac install.
# Downloads the proxy to ~/enrus-proxy, installs it, and makes it start
# automatically when you log in (and restart if it ever crashes).
#
#   Install / update:  curl -fsSL https://raw.githubusercontent.com/yfuyfufyugufy/Enrus/main/proxy-browser/install-mac.sh | bash
#   Uninstall:         bash ~/enrus-proxy/uninstall-mac.sh
set -e

DIR="$HOME/enrus-proxy"
LABEL="com.enrus.proxy-browser"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO_TARBALL="https://github.com/yfuyfufyugufy/Enrus/archive/refs/heads/main.tar.gz"
PORT=3000

say() { printf '\n\033[1m%s\033[0m\n' "$1"; }

# 1. Node.js
if ! command -v node >/dev/null 2>&1; then
  say "Node.js isn't installed."
  echo "Download the LTS version from https://nodejs.org, install it, then run this command again."
  exit 1
fi
NODE_BIN="$(command -v node)"
NODE_MAJOR="$("$NODE_BIN" -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  say "Node.js 20 or newer is needed (you have $("$NODE_BIN" -v))."
  echo "Get the LTS version from https://nodejs.org, then run this again."
  exit 1
fi

# 2. Download
say "Downloading proxy-browser…"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL "$REPO_TARBALL" | tar xz -C "$TMP"
SRC="$(ls -d "$TMP"/*/proxy-browser | head -1)"
if [ ! -f "$SRC/server.js" ]; then
  echo "Couldn't find proxy-browser in the download."
  exit 1
fi

# Keep your own allowlist edits if you're updating
mkdir -p "$DIR"
if [ -f "$DIR/server.js" ] && ! cmp -s "$DIR/server.js" "$SRC/server.js"; then
  cp "$DIR/server.js" "$DIR/server.js.backup"
  echo "(Your old server.js was saved as server.js.backup — copy your ALLOWED_HOSTS back if you'd changed them.)"
fi
cp -R "$SRC"/. "$DIR"/

# 3. Install packages
say "Installing (this takes a moment the first time)…"
cd "$DIR"
npm install --omit=dev --no-audit --no-fund --loglevel=error

# 4. Start automatically at login
say "Setting it to start automatically…"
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
    <key>PATH</key><string>$(dirname "$NODE_BIN"):/usr/bin:/bin:/usr/sbin:/sbin</string>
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
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fs "http://localhost:$PORT/__info" >/dev/null 2>&1; then
    say "✅ Done! The proxy is running on port $PORT and will start by itself from now on."
    echo "Go back to Enrus and open the browser (press Try again if it's still on the setup screen)."
    echo "Allowed sites: edit ALLOWED_HOSTS in $DIR/server.js, then run:  launchctl kickstart -k gui/$(id -u)/$LABEL"
    exit 0
  fi
  sleep 1
done

say "Installed, but it didn't answer yet."
echo "Look at the log for the reason:  cat $DIR/proxy.log"
echo "(If it says the port is in use, something else is already on port $PORT.)"
exit 1
