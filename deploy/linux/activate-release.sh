#!/usr/bin/env bash
# Runs on the server. Verifies an uploaded release artifact, unpacks it into releases/<sha>,
# switches `current` and restarts the systemd user service. Restores the previous release when the
# new one does not come up.
#
#   ssh <user>@<server> bash -s -- <full-git-sha> <artifact-sha256> < deploy/linux/activate-release.sh
#   (upload the artifact to ~/.local/share/orca-worker/incoming/<sha>.tar.gz first)
#
# The output may end up in public CI logs, so it never includes addresses, host names or the journal.
set -Eeuo pipefail

if [[ "$#" != 2 ]]; then
  echo "Usage: activate-release.sh <full-git-sha> <artifact-sha256>" >&2
  exit 64
fi
DEPLOY_SHA="$1"
ARTIFACT_SHA256="$2"
[[ "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Deployment requires a full lowercase Git commit SHA." >&2; exit 64; }
[[ "$ARTIFACT_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "Artifact checksum must be a lowercase SHA-256." >&2; exit 64; }

APP_ROOT="$HOME/.local/share/orca-worker"
RELEASES="$APP_ROOT/releases"
INCOMING="$APP_ROOT/incoming"
CURRENT="$APP_ROOT/current"
ARTIFACT="$INCOMING/$DEPLOY_SHA.tar.gz"
CONFIG="$HOME/.config/orca-worker/config.json"
UNIT="orca-worker.service"
USER_SYSTEMD_DIR="$HOME/.config/systemd/user"
UNIT_TARGET="$USER_SYSTEMD_DIR/$UNIT"
BIN_LINK="$HOME/.local/bin/orca-worker"
KEEP_RELEASES=5

# ssh sessions may lack XDG_RUNTIME_DIR, which systemctl --user needs.
USER_RUNTIME_DIR="/run/user/$(id -u)"
if [[ -z "${XDG_RUNTIME_DIR:-}" && -d "$USER_RUNTIME_DIR" ]]; then
  export XDG_RUNTIME_DIR="$USER_RUNTIME_DIR"
fi
for command_name in systemctl tar sha256sum flock curl install readlink; do
  command -v "$command_name" >/dev/null 2>&1 || { echo "Missing required command: $command_name" >&2; exit 1; }
done

umask 077
mkdir -p "$RELEASES" "$INCOMING" "$USER_SYSTEMD_DIR" "$(dirname "$BIN_LINK")"
exec 9>"$APP_ROOT/deploy.lock"
flock -n 9 || { echo "Another orca-worker deployment is already running." >&2; exit 1; }

# 1) Verify the artifact.
[[ -f "$ARTIFACT" ]] || { echo "Uploaded artifact is missing: $ARTIFACT" >&2; exit 1; }
if ! printf '%s  %s\n' "$ARTIFACT_SHA256" "$ARTIFACT" | sha256sum --check --status; then
  rm -f "$ARTIFACT"
  echo "Artifact checksum mismatch; nothing was changed." >&2
  exit 1
fi

# 2) Unpack into releases/<sha>. A release is immutable, so an existing one is reused.
RELEASE="$RELEASES/$DEPLOY_SHA"
if [[ ! -x "$RELEASE/orca-worker" ]]; then
  STAGE="$(mktemp -d "$RELEASES/.stage.XXXXXX")"
  tar -xzf "$ARTIFACT" -C "$STAGE" --no-same-owner --no-same-permissions
  for file in orca-worker orca-worker.service; do
    if [[ ! -f "$STAGE/$file" || -L "$STAGE/$file" ]]; then
      rm -rf -- "$STAGE"
      echo "Artifact does not contain $file." >&2
      exit 1
    fi
  done
  chmod 0700 "$STAGE/orca-worker"
  rm -rf -- "$RELEASE"
  mv "$STAGE" "$RELEASE"
fi
rm -f "$ARTIFACT"

# 3) The binary must come from this very commit.
version_line="$("$RELEASE/orca-worker" version)"
if [[ "$version_line" != *"build $DEPLOY_SHA "* ]]; then
  echo "The binary does not report the expected build SHA: $version_line" >&2
  exit 1
fi
ln -sfn "$CURRENT/orca-worker" "$BIN_LINK"

# 4) Check the config. On the first deployment there is none: install the binary, explain and stop.
if [[ ! -f "$CONFIG" ]]; then
  [[ -e "$CURRENT" ]] || ln -sfn "$RELEASE" "$CURRENT"
  echo "::error::orca-worker is installed but $CONFIG does not exist." >&2
  echo "Follow docs/setup.md on the server, then re-run this workflow." >&2
  exit 78
fi
if ! "$RELEASE/orca-worker" check --config "$CONFIG" >/dev/null 2>&1; then
  echo "The new release rejects the current config; nothing was switched." >&2
  echo "Run on the server: ~/.local/share/orca-worker/releases/$DEPLOY_SHA/orca-worker check" >&2
  exit 1
fi

# 5) Switch and restart. Any later failure restores the previous release and unit.
PREVIOUS="$(readlink "$CURRENT" 2>/dev/null || true)"
PREVIOUS_UNIT=""
if [[ -f "$UNIT_TARGET" ]]; then
  PREVIOUS_UNIT="$(mktemp "$APP_ROOT/.unit.XXXXXX")"
  cp -p "$UNIT_TARGET" "$PREVIOUS_UNIT"
fi
WAS_ACTIVE=0
systemctl --user is-active --quiet "$UNIT" && WAS_ACTIVE=1

switch_current() {
  ln -sfn "$1" "$CURRENT.tmp"
  mv -Tf "$CURRENT.tmp" "$CURRENT"
}

rollback() {
  local status="$?"
  trap - ERR
  set +e
  echo "Deployment failed; restoring the previous release." >&2
  echo "For the reason run on the server: journalctl --user -u $UNIT -n 50" >&2
  if [[ -n "$PREVIOUS" && "$PREVIOUS" != "$RELEASE" && -x "$PREVIOUS/orca-worker" ]]; then
    switch_current "$PREVIOUS"
  fi
  if [[ -n "$PREVIOUS_UNIT" ]]; then
    install -m 0644 "$PREVIOUS_UNIT" "$UNIT_TARGET"
    rm -f "$PREVIOUS_UNIT"
  fi
  systemctl --user daemon-reload
  if [[ "$WAS_ACTIVE" == 1 && -n "$PREVIOUS" && "$PREVIOUS" != "$RELEASE" ]]; then
    systemctl --user restart "$UNIT"
  else
    systemctl --user stop "$UNIT"
  fi
  exit "$status"
}
trap rollback ERR

switch_current "$RELEASE"
install -m 0644 "$RELEASE/orca-worker.service" "$UNIT_TARGET"
systemctl --user daemon-reload
systemctl --user enable "$UNIT" >/dev/null 2>&1
systemctl --user restart "$UNIT"

# 6) The admin socket must report the new build, and every listener must answer /health with 401.
status_json=""
for _ in $(seq 1 30); do
  if status_json="$("$CURRENT/orca-worker" status --json --config "$CONFIG" 2>/dev/null)" &&
    [[ "$status_json" == *"\"build\":\"$DEPLOY_SHA\""* ]]; then
    break
  fi
  status_json=""
  sleep 1
done
if [[ -z "$status_json" ]]; then
  echo "The new release did not come up within 30 seconds." >&2
  false
fi
mapfile -t urls < <(grep -o '"listening":\[[^]]*\]' <<<"$status_json" | grep -o 'http://[^"]*')
if [[ "${#urls[@]}" == 0 ]]; then
  echo "The new release reports no listeners." >&2
  false
fi
for url in "${urls[@]}"; do
  code="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 "$url/health" || true)"
  if [[ "$code" != 401 ]]; then
    echo "A listener did not answer /health with 401 (got $code)." >&2
    false
  fi
done
trap - ERR
rm -f "$PREVIOUS_UNIT"

# 7) Remove old releases, but never the current or the previous one.
kept=0
while IFS= read -r name; do
  [[ "$name" =~ ^[0-9a-f]{40}$ ]] || continue
  kept=$((kept + 1))
  path="$RELEASES/$name"
  [[ "$path" == "$RELEASE" || "$path" == "$PREVIOUS" ]] && continue
  if ((kept > KEEP_RELEASES)); then rm -rf -- "$path"; fi
done < <(ls -1t "$RELEASES")

agent_state="connected"
[[ "$status_json" == *'"agent":null'* ]] && agent_state="not connected yet"
echo "Deployed orca-worker ${DEPLOY_SHA:0:12} (${#urls[@]} listeners, agent $agent_state)."
