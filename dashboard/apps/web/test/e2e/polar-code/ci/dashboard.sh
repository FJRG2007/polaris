#!/usr/bin/env bash
# Stops the dashboard on port 3000, if one runs, and starts the built one again
# with this environment: the night test puts its own GitHub and model hosts in
# E2E_PROVIDER_STUB_MAP, and restarts it in the middle of a task. Called from
# night.e2e.ts, so what vitest adds to its own environment is taken back out.
# Reads E2E_ARTIFACTS_DIR, E2E_BASE_URL.
set -eo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../../../.."

fuser -k -TERM 3000/tcp > /dev/null 2>&1 || true
for attempt in $(seq 1 60); do
  fuser 3000/tcp > /dev/null 2>&1 || break
  if [ "$attempt" = "30" ]; then fuser -k -KILL 3000/tcp > /dev/null 2>&1 || true; fi
  sleep 1
done

env -u VITEST -u VITEST_MODE -u VITEST_WORKER_ID -u VITEST_POOL_ID -u TEST -u BASE_URL -u MODE \
  -u DEV -u PROD -u SSR NODE_ENV=production \
  NODE_OPTIONS="--import $PWD/test/e2e/polar-code/stub/redirect.mjs" \
  nohup npx next start -H 0.0.0.0 -p 3000 >> "$E2E_ARTIFACTS_DIR/server-night.log" 2>&1 < /dev/null &

for attempt in $(seq 1 90); do
  if curl -fsS -o /dev/null "$E2E_BASE_URL/oauth/login"; then
    echo "The dashboard answered after ${attempt} tries."
    exit 0
  fi
  sleep 2
done
echo "The dashboard did not answer in three minutes:"
tail -50 "$E2E_ARTIFACTS_DIR/server-night.log"
exit 1
