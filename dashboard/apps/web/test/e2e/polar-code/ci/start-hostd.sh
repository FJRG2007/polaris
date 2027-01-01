#!/usr/bin/env bash
# Starts the built hostd for a browser test and waits for its socket. Run from
# the repository root, with POLARIS_HOSTD_* and E2E_ARTIFACTS_DIR set.
set -eo pipefail

sudo -b env \
  POLARIS_HOSTD_SOCKET="$POLARIS_HOSTD_SOCKET" \
  POLARIS_HOSTD_TOKEN_FILE="$POLARIS_HOSTD_TOKEN_FILE" \
  POLARIS_HOSTD_AUTOUPDATE=false \
  POLARIS_HOSTD_MOUNT_ROOT="$RUNNER_TEMP/hostd/mnt" \
  POLARIS_HOSTD_DEPLOY_DIR="$RUNNER_TEMP/hostd/deploy" \
  POLARIS_HOSTD_VOLUME_DIR="$RUNNER_TEMP/hostd/volumes" \
  sh -c "exec target/release/polaris-hostd > '$E2E_ARTIFACTS_DIR/hostd.log' 2>&1"
for attempt in $(seq 1 60); do
  if sudo test -S "$POLARIS_HOSTD_SOCKET" && sudo test -f "$POLARIS_HOSTD_TOKEN_FILE"; then
    # The dashboard runs as the runner's user, as the web container
    # reads the socket volume in production.
    sudo chmod 0666 "$POLARIS_HOSTD_SOCKET"
    sudo chmod 0644 "$POLARIS_HOSTD_TOKEN_FILE"
    sudo chmod 0755 "$RUNNER_TEMP/hostd"
    echo "hostd is up after ${attempt} tries."
    exit 0
  fi
  sleep 1
done
echo "hostd did not start:"; sudo cat "$E2E_ARTIFACTS_DIR/hostd.log"; exit 1
