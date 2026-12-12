# One-shot updater image. polaris-hostd's POST /v1/update spawns a short-lived
# container from this image to perform a full, correct update: it runs the repo's
# own install.sh (git pull, reconcile .env, pull images, apply migrations,
# redeploy, verify) against the host Docker Engine, then exits.
#
# At runtime hostd bind-mounts the host repo checkout and the Docker socket into
# the container, so it carries git (to pull), the Docker CLI with its compose and
# buildx plugins (to rebuild and redeploy), and openssl (install.sh generates/reconciles secrets with it). It is
# never long-running and holds no state.
#
# Build context is dashboard/docker (dashboard-publish.yml), so the Go tools
# script beside this folder is in reach.

# The Docker CLI and its compose and buildx plugins, compiled from their tagged
# sources with this Go and patched libraries by the same script, at the same
# versions, as the host daemon's image (crates/polaris-hostd/Dockerfile), rather
# than Docker's release binaries or Alpine's packages, which carry the older Go
# and libraries the scans flag. Cross-compiled on the build machine, so the arm64
# image needs no emulation for it.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.25 AS go-tools
RUN apk add --no-cache git
ARG TARGETARCH
COPY go-tools/build.sh /go-tools/build.sh
RUN OUT=/out sh /go-tools/build.sh docker compose buildx

# Pinned to the Alpine minor, as the hostd image is, so a rebuild never moves to
# a new release on its own; `apk upgrade` picks up that branch's fixes.
FROM alpine:3.25

# Changed by CI once a week (dashboard-publish.yml), so the `apk upgrade` below
# runs again then even when a layer cache holds an older one.
ARG POLARIS_OS_REFRESH=""
RUN set -eu; \
    echo "packages as of ${POLARIS_OS_REFRESH:-this build}"; \
    apk upgrade --no-cache; \
    apk add --no-cache git openssl

COPY --from=go-tools /out/docker /usr/local/bin/docker
COPY --from=go-tools /out/docker-compose /out/docker-buildx /usr/local/libexec/docker/cli-plugins/
RUN docker --version && docker compose version && docker buildx version

# The bind-mounted repo is owned by the host user, not root-in-container, which
# would trip git's "dubious ownership" guard and abort the pull. This container
# is ephemeral and only ever runs our own install.sh, so trusting any mounted
# checkout is safe and keeps the update hands-off.
RUN git config --system --add safe.directory '*'
