#!/usr/bin/env bash
# Installs or updates the agent as a LaunchAgent, from a checkout of this repository:
#
#   ./deploy/macos/install-agent.sh              compile this checkout, install it under
#                                                ~/.local/share/orca-worker-agent and (re)start it
#   ./deploy/macos/install-agent.sh --uninstall  remove the LaunchAgent (config and binaries stay)
#
# The config is ~/.config/orca-worker/agent.json (created by `orca-worker init-agent`).
set -Eeuo pipefail

LABEL="${ORCA_WORKER_AGENT_LABEL:-dev.orca-worker.agent}"
APP_ROOT="${ORCA_WORKER_AGENT_ROOT:-$HOME/.local/share/orca-worker-agent}"
CONFIG="${ORCA_WORKER_AGENT_CONFIG:-$HOME/.config/orca-worker/agent.json}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="${ORCA_WORKER_AGENT_LOG:-$HOME/Library/Logs/orca-worker-agent.log}"
DOMAIN="gui/$(id -u)"
REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
KEEP_RELEASES=3

[[ "$(uname -s)" == Darwin ]] || { echo "This script is for macOS." >&2; exit 1; }
[[ "$LABEL" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Not a valid LaunchAgent label: $LABEL" >&2; exit 64; }

loaded() { launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; }

# bootout returns while the old agent is still finishing its jobs, and bootstrap fails until then.
stop_agent() {
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  for _ in $(seq 1 60); do
    loaded || return 0
    sleep 0.5
  done
  echo "The running agent did not stop." >&2
  return 1
}

if [[ "${1:-}" == "--uninstall" ]]; then
  stop_agent
  rm -f "$PLIST"
  echo "Removed $LABEL ($CONFIG and $APP_ROOT are kept)"
  exit 0
fi

BUN="$(command -v bun || true)"
[[ -n "$BUN" ]] || BUN="$HOME/.bun/bin/bun"
[[ -x "$BUN" ]] || { echo "bun not found (https://bun.com)." >&2; exit 1; }
"$BUN" -e 'process.exit(Bun.semver.order(Bun.version, "1.5.0") < 0 ? 1 : 0)' ||
  { echo "Bun 1.5 or newer is required (found $("$BUN" --version)); run bun upgrade." >&2; exit 1; }
[[ -f "$CONFIG" ]] || {
  echo "No agent config: $CONFIG" >&2
  echo "  ./orca-worker init-agent --server ws://<server Tailscale IP>:47831/agent" >&2
  exit 1
}

sha="$(git -C "$REPO_DIR" rev-parse HEAD 2>/dev/null || echo dev)"
if [[ "$sha" != dev && -n "$(git -C "$REPO_DIR" status --porcelain -- src web 2>/dev/null)" ]]; then
  sha="$sha-dirty"
fi
RELEASE="$APP_ROOT/releases/$(date +%Y%m%d-%H%M%S)-${sha:0:12}"
umask 077
mkdir -p "$RELEASE" "$(dirname "$PLIST")" "$(dirname "$LOG")"

(cd "$REPO_DIR" && "$BUN" install --frozen-lockfile --production >/dev/null)
"$BUN" "$REPO_DIR/scripts/build.ts" --sha "$sha" --outfile "$RELEASE/orca-worker" >/dev/null
"$RELEASE/orca-worker" version
# Validate the config with the new binary before touching the running agent.
"$RELEASE/orca-worker" agent-check --config "$CONFIG"

ln -sfn "$RELEASE" "$APP_ROOT/current"

xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' <<<"$1"; }
cat >"$PLIST.tmp" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$APP_ROOT/current/orca-worker")</string>
    <string>agent</string>
    <string>--config</string>
    <string>$(xml "$CONFIG")</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string>
  </dict>
</dict>
</plist>
PLIST
chmod 0644 "$PLIST.tmp"
plutil -lint "$PLIST.tmp" >/dev/null
mv -f "$PLIST.tmp" "$PLIST"

stop_agent
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null

# Remove old releases, but never the current one.
current="$(readlink "$APP_ROOT/current")"
kept=0
while IFS= read -r name; do
  kept=$((kept + 1))
  [[ "$APP_ROOT/releases/$name" == "$current" ]] && continue
  if ((kept > KEEP_RELEASES)); then rm -rf -- "${APP_ROOT:?}/releases/$name"; fi
done < <(ls -1t "$APP_ROOT/releases")

sleep 2
if launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -q 'state = running'; then
  echo "Running: $LABEL  (log $LOG)"
else
  echo "The agent did not start; see $LOG" >&2
  tail -n 20 "$LOG" >&2 || true
  exit 1
fi
tail -n 3 "$LOG" || true
