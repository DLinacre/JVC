#!/usr/bin/env bash
# One-line install of the JVC / Bush / Vestel TV remote bridge as a service that starts on boot.
#
#   curl -fsSL https://raw.githubusercontent.com/DLinacre/JVC/main/install.sh | bash
#
# Works on Linux (systemd: Raspberry Pi OS, Ubuntu, Debian...) and macOS (launchd).
# Re-running it updates an existing install. Uninstall: install.sh --uninstall
set -euo pipefail

REPO="DLinacre/JVC"
BRANCH="${JVC_BRANCH:-main}"
DIR="${JVC_DIR:-$HOME/.jvc-remote}"
PORT="${PORT:-8765}"
SERVICE="jvc-remote"

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
die() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

uninstall() {
  if [[ "$(uname -s)" == "Darwin" ]]; then
    launchctl bootout "gui/$(id -u)/com.jvc.remote" 2>/dev/null || true
    rm -f "$HOME/Library/LaunchAgents/com.jvc.remote.plist"
  else
    systemctl --user disable --now "$SERVICE" 2>/dev/null || true
    rm -f "$HOME/.config/systemd/user/$SERVICE.service"
  fi
  say "Service removed. Files are still in $DIR (delete the folder to remove everything)."
  exit 0
}
[[ "${1:-}" == "--uninstall" ]] && uninstall

# ---- Node.js ---------------------------------------------------------------
need_node() {
  cat >&2 <<MSG
Node.js 18 or newer is required.
  Raspberry Pi / Debian / Ubuntu:  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs
  macOS (Homebrew):                brew install node
  Anything else:                   https://nodejs.org/en/download
Then run this installer again.
MSG
  exit 1
}
command -v node >/dev/null 2>&1 || need_node
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$NODE_MAJOR" -ge 18 ]] || need_node
NODE_BIN="$(command -v node)"

# ---- Download / update -----------------------------------------------------
if [[ -d "$DIR/.git" ]] && command -v git >/dev/null 2>&1; then
  say "Updating $DIR"
  git -C "$DIR" pull --ff-only -q
elif command -v git >/dev/null 2>&1; then
  say "Downloading to $DIR"
  rm -rf "$DIR"
  git clone -q --depth 1 -b "$BRANCH" "https://github.com/$REPO.git" "$DIR"
else
  say "Downloading to $DIR (tarball)"
  rm -rf "$DIR"; mkdir -p "$DIR"
  curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$BRANCH" | tar -xz -C "$DIR" --strip-components=1
fi

# ---- Service ---------------------------------------------------------------
if [[ "$(uname -s)" == "Darwin" ]]; then
  PLIST="$HOME/Library/LaunchAgents/com.jvc.remote.plist"
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.jvc.remote</string>
  <key>ProgramArguments</key><array><string>$NODE_BIN</string><string>$DIR/server.js</string><string>--no-open</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict><key>PORT</key><string>$PORT</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/jvc-remote.log</string>
  <key>StandardErrorPath</key><string>$DIR/jvc-remote.log</string>
</dict></plist>
PL
  launchctl bootout "gui/$(id -u)/com.jvc.remote" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  say "Installed as a launchd agent (starts at login)."
else
  command -v systemctl >/dev/null 2>&1 || die "systemd not found - start manually with: cd $DIR && node server.js"
  UNIT_DIR="$HOME/.config/systemd/user"; mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/$SERVICE.service" <<UNIT
[Unit]
Description=JVC / Bush / Vestel TV remote bridge
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=$NODE_BIN $DIR/server.js --no-open
WorkingDirectory=$DIR
Environment=PORT=$PORT
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now "$SERVICE"
  # keep running after logout / at boot without a login session
  command -v loginctl >/dev/null 2>&1 && loginctl enable-linger "$USER" 2>/dev/null || true
  say "Installed as a systemd user service (starts at boot). Logs: journalctl --user -u $SERVICE -f"
fi

# ---- Done ------------------------------------------------------------------
IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
[[ -z "$IP" ]] && IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo localhost)"
cat <<MSG

  Remote is running.  Open on your phone (same WiFi):   http://$IP:$PORT
  It finds your TV by itself (switch the TV on). Tap "Install" in the page to add it to your home screen.

MSG
