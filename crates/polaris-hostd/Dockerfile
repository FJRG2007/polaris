# polaris-hostd container image. Builds the static host daemon and ships it on a
# minimal Alpine runtime carrying the Docker CLI with its compose and buildx
# plugins (deploys, builds, and POST /v1/update launching the one-shot updater
# container) and Nixpacks.
#
# Build context is the repository ROOT (the Rust workspace), set by the hostd
# service in dashboard/docker/docker-compose.yml. See .dockerignore for scope.

# ---------------------------------------------------------------------------
# Builder - compile the daemon to a static musl binary (Alpine rust is musl).
# ---------------------------------------------------------------------------
FROM rust:1-alpine AS builder

RUN apk add --no-cache musl-dev

WORKDIR /build
COPY . .

# Only the daemon is built; the other workspace members are not compiled.
RUN cargo build --release -p polaris-hostd

# ---------------------------------------------------------------------------
# Go tools - the Docker CLI and its compose and buildx plugins, compiled from
# their tagged sources with this Go and patched libraries
# (dashboard/docker/go-tools/build.sh, which the updater image shares). Docker's
# release binaries carry the Go and the libraries each release locked, and those
# were this image's critical and high findings. Built on the build machine for
# the target architecture, so no emulation is involved.
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine3.25 AS go-tools
RUN apk add --no-cache git
ARG TARGETARCH
COPY dashboard/docker/go-tools/build.sh /go-tools/build.sh
RUN OUT=/out sh /go-tools/build.sh docker compose buildx

# ---------------------------------------------------------------------------
# Runner - Alpine + the Docker CLI and its plugins. Runs as root: the daemon brokers
# privileged host operations and reaches the Docker socket. It listens on a
# unix socket (0660) guarded by a per-run bearer token.
# ---------------------------------------------------------------------------
# Pinned to the Alpine minor so a rebuild never moves to a new release on its
# own; `apk upgrade` below picks up that branch's fixes on every rebuild. The
# daemon installs NUT, cifs-utils and nfs-utils from the same branch on first use
# (src/packages.rs), so bumping this line moves those too.
FROM alpine:3.25

# docker drives builds and pulls, and deploys run `docker compose up`: without
# the compose plugin the daemon has no `compose` subcommand and every deploy
# fails. buildx stays because `docker build` and compose builds need BuildKit,
# and without it any Dockerfile using `RUN --mount` fails. All three come from
# the `go-tools` stage above; their versions are pinned in build.sh.
#
# Nixpacks auto-builds repositories that ship no Dockerfile. It is pinned by
# version and checked against a SHA-256 here; moving it is editing these lines,
# never `latest`.
#   nixpacks:   https://github.com/railwayapp/nixpacks/releases/tag/v1.29.0 (no
#     published checksum; computed from the release asset)
ARG TARGETARCH
ARG NIXPACKS_VERSION=1.29.0
ARG NIXPACKS_SHA256_AMD64=b8bf8b3c00d171b0abd5a7f73a31f3c2a6baed263b8393018227da530f8609cf
ARG NIXPACKS_SHA256_ARM64=2b0081e10187d0a3ffde12b474cde1ddff4a3dbe2e09e2640df195d2635ea3e0
# Changed by CI once a week (dashboard-publish.yml), so the `apk upgrade` below
# runs again then even when everything above it came from the layer cache.
ARG POLARIS_OS_REFRESH=""
# tar unpacks the build context for Nixpacks.
# nut (/v1/ups), cifs-utils (SMB shares) and nfs-utils (NFS shares) are NOT here:
# their dependencies carry advisories (libmodbus, net-snmp, libwbclient, and the
# python3 and sqlite that nfs-utils pulls in for helpers the daemon never runs)
# and most hosts never use any of them, so the daemon installs each the first
# time it is needed and keeps the packages on its cache volume for the next start.
RUN set -eu; \
    echo "packages as of ${POLARIS_OS_REFRESH:-this build}"; \
    apk upgrade --no-cache; \
    apk add --no-cache tar ca-certificates; \
    case "$TARGETARCH" in \
        amd64) NARCH=x86_64; NSUM="$NIXPACKS_SHA256_AMD64" ;; \
        arm64) NARCH=aarch64; NSUM="$NIXPACKS_SHA256_ARM64" ;; \
        *) echo "hostd: no build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    wget -q -O /tmp/nixpacks.tar.gz \
        "https://github.com/railwayapp/nixpacks/releases/download/v${NIXPACKS_VERSION}/nixpacks-v${NIXPACKS_VERSION}-${NARCH}-unknown-linux-musl.tar.gz"; \
    echo "$NSUM  /tmp/nixpacks.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/nixpacks.tar.gz -C /usr/local/bin nixpacks; \
    chmod 0755 /usr/local/bin/nixpacks; \
    rm -f /tmp/nixpacks.tar.gz

COPY --from=go-tools /out/docker /usr/local/bin/docker
COPY --from=go-tools /out/docker-compose /out/docker-buildx /usr/local/libexec/docker/cli-plugins/
RUN docker --version && docker compose version && docker buildx version

COPY --from=builder /build/target/release/polaris-hostd /usr/local/bin/polaris-hostd

ENTRYPOINT ["/usr/local/bin/polaris-hostd"]
