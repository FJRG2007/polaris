#!/usr/bin/env bash
# Makes the session machine image one whose Claude Code and Codex are already
# signed in, so a session can switch to either on the machine's own login
# (switch.e2e.ts). Fixture values only: every call goes to the scripted model,
# which session-overlay.sh pointed both tools at. Reads SESSION_IMAGE and
# RUNNER_TEMP. Runs after the other scenarios, which start on seeded keys.
set -eo pipefail

dir="$RUNNER_TEMP/switch-overlay"
mkdir -p "$dir"
printf 'FROM %s\nENV ANTHROPIC_AUTH_TOKEN=e2e-fixture-login-not-a-secret\nENV OPENAI_API_KEY=sk-e2e-fixture-login-not-a-secret\n' \
  "$SESSION_IMAGE" > "$dir/Dockerfile"
docker build -t "$SESSION_IMAGE" "$dir"
