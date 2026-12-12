# polaris-edge-guard image. Build context is the dashboard root (same as the web
# image), so the workspace and @polaris/core are available. The guard is bundled
# into a single file by tsup, so the runtime stage is just node + one file - a
# minimal, reliable sentinel with no node_modules to resolve at boot.

FROM node:22-bookworm-slim AS builder
WORKDIR /build

# Manifests first so the install layer is cached until dependencies change. Not
# only this service's: `npm ci` resolves the lockfile against every member it
# names, and a member whose manifest is absent is a member whose dependencies
# never arrive - which surfaces much later, as another package failing to build
# for want of one of its own imports. So whatever is copied here, everything it
# asks for is copied too, which a test in the web app checks.
COPY package.json package-lock.json ./
COPY packages/agent-runtime/package.json ./packages/agent-runtime/
COPY packages/auth/package.json ./packages/auth/
COPY packages/config/package.json ./packages/config/
COPY packages/core/package.json ./packages/core/
COPY packages/core-rs/package.json ./packages/core-rs/
COPY packages/db/package.json ./packages/db/
COPY packages/deploy/package.json ./packages/deploy/
COPY packages/docker/package.json ./packages/docker/
COPY packages/docx/package.json ./packages/docx/
COPY packages/hostd-client/package.json ./packages/hostd-client/
COPY packages/messaging/package.json ./packages/messaging/
COPY packages/pptx/package.json ./packages/pptx/
COPY packages/ssh/package.json ./packages/ssh/
COPY packages/storage/package.json ./packages/storage/
COPY packages/ui/package.json ./packages/ui/
COPY services/edge-guard/package.json ./services/edge-guard/
# Plain `npm ci`, no BuildKit cache mount: an update builds this on the operator's
# own machine, and `docker compose` falls back to the classic builder wherever the
# buildx plugin is absent - which rejects `RUN --mount` and fails the update.
RUN npm ci --ignore-scripts

COPY . .
# @polaris/core must be built first (the guard bundles from its dist), after the
# @polaris/core-rs facades it imports, then bundle.
RUN npm run build -w @polaris/core-rs && npm run build -w @polaris/core && npm run build -w @polaris/edge-guard

# Alpine, patched at build, and without npm, yarn or corepack: the guard runs
# one bundled file with no native addon, so it needs nothing Debian carries -
# and Debian's base packages were every vulnerability left in the image, none
# of them with a fix.
FROM node:22-alpine3.24 AS runner
WORKDIR /app
ENV NODE_ENV=production
# Name lookups share libuv's four-thread pool by default; a dead internet line
# makes each outside one hang ~10 s, and four of them stall everything else.
ENV UV_THREADPOOL_SIZE=16
# The bundle is self-contained; nothing else from the workspace is needed.
COPY --from=builder /build/services/edge-guard/dist/index.js ./index.js
# The intel volume is mounted read-only here, but ownership is decided by whichever
# container mounts it first: if that is this one and the mountpoint is root-owned,
# the control plane can never write the list this guard reads. Created node-owned
# in both images so the order stops mattering.
ARG POLARIS_OS_REFRESH=""
RUN echo "packages as of ${POLARIS_OS_REFRESH:-this build}" \
    && apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && mkdir -p /edge-intel && chown -R node:node /edge-intel
USER node
# 8080 answers Traefik's forwardAuth question; 8081 IS the upstream for a route whose
# response gets rewritten. Both are declared so `docker ps` shows what the container
# actually serves - a guard listed as 8080-only reads as one that has no proxy.
EXPOSE 8080 8081
CMD ["node", "index.js"]
