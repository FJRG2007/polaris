#!/usr/bin/env bash
# Layers the stub model's address over the session machine image, under the
# same tag, and puts the registry out of reach so it is not pulled over. Reads
# E2E_GATEWAY, SESSION_IMAGE and RUNNER_TEMP.
set -eo pipefail

dir="$RUNNER_TEMP/session-overlay"
mkdir -p "$dir"
printf '{"env":{"ANTHROPIC_BASE_URL":"http://%s:4010","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC":"1","DISABLE_AUTOUPDATER":"1"}}\n' \
  "$E2E_GATEWAY" > "$dir/managed-settings.json"
printf 'openai_base_url = "http://%s:4010/v1"\n' "$E2E_GATEWAY" > "$dir/managed_config.toml"
printf 'FROM %s\nCOPY managed-settings.json /etc/claude-code/managed-settings.json\nCOPY managed_config.toml /etc/codex/managed_config.toml\nENV ANTHROPIC_BASE_URL=http://%s:4010\nENV OPENAI_BASE_URL=http://%s:4010/v1\nENV GOOGLE_GEMINI_BASE_URL=http://%s:4020\n' \
  "$SESSION_IMAGE" "$E2E_GATEWAY" "$E2E_GATEWAY" "$E2E_GATEWAY" > "$dir/Dockerfile"
cat "$dir/managed-settings.json" "$dir/managed_config.toml"
docker build -t "$SESSION_IMAGE" "$dir"
# The dashboard refreshes the session image from the registry behind
# the first session (`upWithSessionImage`), which put the published
# image back under this tag and started every later session - plr's
# included - without the stub's address. The registry is out of
# reach from here on; the refresh fails and is only warned about.
echo "0.0.0.0 ghcr.io" | sudo tee -a /etc/hosts
