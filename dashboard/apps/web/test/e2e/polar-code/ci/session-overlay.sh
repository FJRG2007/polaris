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
# The night test's GitHub (stub/github-stub.mjs): the session's git reaches
# https://github.com/ through the stub as its proxy, and trusts the certificate
# made here for it. The remote, the credential helper and TLS verification stay
# exactly what a real session has.
tls="$RUNNER_TEMP/github-tls"
mkdir -p "$tls"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Night test CA" \
  -keyout "$tls/ca.key" -out "$tls/ca.pem"
openssl req -newkey rsa:2048 -nodes -subj "/CN=github.com" \
  -keyout "$tls/server.key" -out "$tls/server.csr"
printf 'subjectAltName=DNS:github.com,DNS:api.github.com\nextendedKeyUsage=serverAuth\n' > "$tls/server.ext"
openssl x509 -req -in "$tls/server.csr" -CA "$tls/ca.pem" -CAkey "$tls/ca.key" -CAcreateserial \
  -days 2 -extfile "$tls/server.ext" -out "$tls/server.pem"
cp "$tls/ca.pem" "$dir/github-ca.pem"
printf 'FROM %s\nCOPY managed-settings.json /etc/claude-code/managed-settings.json\nCOPY managed_config.toml /etc/codex/managed_config.toml\nENV ANTHROPIC_BASE_URL=http://%s:4010\nENV OPENAI_BASE_URL=http://%s:4010/v1\nENV GOOGLE_GEMINI_BASE_URL=http://%s:4020\nCOPY github-ca.pem /etc/polaris-e2e/github-ca.pem\nRUN git config --system http.https://github.com/.proxy http://%s:4030 && git config --system http.https://github.com/.sslCAInfo /etc/polaris-e2e/github-ca.pem\n' \
  "$SESSION_IMAGE" "$E2E_GATEWAY" "$E2E_GATEWAY" "$E2E_GATEWAY" "$E2E_GATEWAY" > "$dir/Dockerfile"
cat "$dir/managed-settings.json" "$dir/managed_config.toml"
docker build -t "$SESSION_IMAGE" "$dir"
# A review run happens in `node:24` (agent-server-executor.ts), not in the
# session image: the same proxy and certificate, layered under that tag, for git
# and for Node. The model's address is given the way the session image gets it.
run="$RUNNER_TEMP/run-overlay"
mkdir -p "$run"
cp "$tls/ca.pem" "$run/github-ca.pem"
{
  printf 'FROM node:24\n'
  printf 'COPY github-ca.pem /etc/polaris-e2e/github-ca.pem\n'
  printf 'ENV ANTHROPIC_BASE_URL=http://%s:4010\n' "$E2E_GATEWAY"
  printf 'ENV NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://%s:4030\n' "$E2E_GATEWAY"
  printf 'ENV NO_PROXY=%s,127.0.0.1,localhost,registry.npmjs.org\n' "$E2E_GATEWAY"
  printf 'ENV NODE_EXTRA_CA_CERTS=/etc/polaris-e2e/github-ca.pem\n'
  printf 'RUN git config --system http.https://github.com/.proxy http://%s:4030' "$E2E_GATEWAY"
  printf ' && git config --system http.https://github.com/.sslCAInfo /etc/polaris-e2e/github-ca.pem\n'
} > "$run/Dockerfile"
docker build -t node:24 "$run"
# The dashboard refreshes the session image from the registry behind
# the first session (`upWithSessionImage`), which put the published
# image back under this tag and started every later session - plr's
# included - without the stub's address. The registry is out of
# reach from here on; the refresh fails and is only warned about.
echo "0.0.0.0 ghcr.io" | sudo tee -a /etc/hosts
