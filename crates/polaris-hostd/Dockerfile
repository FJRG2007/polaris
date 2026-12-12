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
# Runner - Alpine + the Docker CLI and its plugins. Runs as root: the daemon brokers
# privileged host operations and reaches the Docker socket. It listens on a
# unix socket (0660) guarded by a per-run bearer token.
# ---------------------------------------------------------------------------
# Pinned to the Alpine minor so a rebuild never moves to a new release on its
# own; `apk upgrade` below picks up that branch's fixes on every rebuild. The
# daemon installs NUT, cifs-utils and nfs-utils from the same branch on first use
# (src/packages.rs), so bumping this line moves those too.
FROM alpine:3.24

# docker drives builds and pulls, and deploys run `docker compose up`: without
# the compose plugin the daemon has no `compose` subcommand and every deploy
# fails. buildx stays because `docker build` and compose builds need BuildKit,
# and without it any Dockerfile using `RUN --mount` fails.
#
# All three are Docker's own release binaries, pinned by version and checked
# against a SHA-256 here, rather than Alpine's packages: those trail the
# releases, and the Go libraries compiled into an older build (golang.org/x/net,
# moby/go-archive) were where this image's critical findings were. Moving a
# version is editing these lines, never `latest`.
#   docker CLI: https://download.docker.com/linux/static/stable/<arch>/docker-29.10.2.tgz.sha256
#   compose:    https://github.com/docker/compose/releases/download/v5.8.1/checksums.txt
#   buildx:     https://github.com/docker/buildx/releases/download/v0.39.1/checksums.txt
#   nixpacks:   https://github.com/railwayapp/nixpacks/releases/tag/v1.29.0 (no
#     published checksum; same as the docker CLI)
ARG TARGETARCH
ARG DOCKER_VERSION=29.10.2
ARG DOCKER_SHA256_AMD64=6813af07af22b513006ef8c5a06ce9de8e19342274fdd300999ebd11ef5501d9
ARG DOCKER_SHA256_ARM64=99b00c61e432feedd1c723fb95c9d8b639e7d46948d527346764f467611d205f
ARG COMPOSE_VERSION=5.8.1
ARG COMPOSE_SHA256_AMD64=cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359
ARG COMPOSE_SHA256_ARM64=e169103deb35aa6633a78eca0a2a0658275d573dd689a33c839c71badfa00cce
ARG BUILDX_VERSION=0.39.1
ARG BUILDX_SHA256_AMD64=903090816da68f8bc1a2ff5346dd163a5adacfce4548d003c75df42cd47a9bf4
ARG BUILDX_SHA256_ARM64=05c88e0f9152825e609a1cdb391faf14d5f94d23d071eaecb87bae69d98da8b8
# Nixpacks auto-builds repositories that ship no Dockerfile.
ARG NIXPACKS_VERSION=1.29.0
ARG NIXPACKS_SHA256_AMD64=b8bf8b3c00d171b0abd5a7f73a31f3c2a6baed263b8393018227da530f8609cf
ARG NIXPACKS_SHA256_ARM64=2b0081e10187d0a3ffde12b474cde1ddff4a3dbe2e09e2640df195d2635ea3e0
# tar unpacks the build context for Nixpacks.
# nut (/v1/ups), cifs-utils (SMB shares) and nfs-utils (NFS shares) are NOT here:
# their dependencies carry advisories (libmodbus, net-snmp, libwbclient, and the
# python3 and sqlite that nfs-utils pulls in for helpers the daemon never runs)
# and most hosts never use any of them, so the daemon installs each the first
# time it is needed and keeps the packages on its cache volume for the next start.
RUN set -eu; \
    apk upgrade --no-cache; \
    apk add --no-cache tar ca-certificates; \
    case "$TARGETARCH" in \
        amd64) DARCH=x86_64; CARCH=x86_64; BARCH=amd64; NARCH=x86_64; \
            DSUM="$DOCKER_SHA256_AMD64"; CSUM="$COMPOSE_SHA256_AMD64"; \
            BSUM="$BUILDX_SHA256_AMD64"; NSUM="$NIXPACKS_SHA256_AMD64" ;; \
        arm64) DARCH=aarch64; CARCH=aarch64; BARCH=arm64; NARCH=aarch64; \
            DSUM="$DOCKER_SHA256_ARM64"; CSUM="$COMPOSE_SHA256_ARM64"; \
            BSUM="$BUILDX_SHA256_ARM64"; NSUM="$NIXPACKS_SHA256_ARM64" ;; \
        *) echo "hostd: no Docker build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    plugins=/usr/local/libexec/docker/cli-plugins; \
    mkdir -p "$plugins"; \
    wget -q -O /tmp/docker.tgz \
        "https://download.docker.com/linux/static/stable/${DARCH}/docker-${DOCKER_VERSION}.tgz"; \
    echo "$DSUM  /tmp/docker.tgz" | sha256sum -c -; \
    tar -xzf /tmp/docker.tgz -C /usr/local/bin --strip-components=1 docker/docker; \
    wget -q -O "$plugins/docker-compose" \
        "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-${CARCH}"; \
    echo "$CSUM  $plugins/docker-compose" | sha256sum -c -; \
    wget -q -O "$plugins/docker-buildx" \
        "https://github.com/docker/buildx/releases/download/v${BUILDX_VERSION}/buildx-v${BUILDX_VERSION}.linux-${BARCH}"; \
    echo "$BSUM  $plugins/docker-buildx" | sha256sum -c -; \
    wget -q -O /tmp/nixpacks.tar.gz \
        "https://github.com/railwayapp/nixpacks/releases/download/v${NIXPACKS_VERSION}/nixpacks-v${NIXPACKS_VERSION}-${NARCH}-unknown-linux-musl.tar.gz"; \
    echo "$NSUM  /tmp/nixpacks.tar.gz" | sha256sum -c -; \
    tar -xzf /tmp/nixpacks.tar.gz -C /usr/local/bin nixpacks; \
    chmod 0755 /usr/local/bin/docker /usr/local/bin/nixpacks "$plugins/docker-compose" "$plugins/docker-buildx"; \
    rm -f /tmp/docker.tgz /tmp/nixpacks.tar.gz; \
    docker --version; docker compose version; docker buildx version

COPY --from=builder /build/target/release/polaris-hostd /usr/local/bin/polaris-hostd

ENTRYPOINT ["/usr/local/bin/polaris-hostd"]
