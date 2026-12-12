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
# Pinned to the Alpine minor, as the hostd image is, so a rebuild never moves to
# a new release on its own; `apk upgrade` picks up that branch's fixes.
FROM alpine:3.24

# The Docker CLI and its compose and buildx plugins are Docker's own release
# binaries, pinned by version and checked against a SHA-256, rather than Alpine's packages, which
# trail the releases and carry the older Go libraries the scans flag. The same
# versions as the host daemon's image (crates/polaris-hostd/Dockerfile), where
# the sources of the checksums are listed; move both together.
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
RUN set -eu; \
    apk upgrade --no-cache; \
    apk add --no-cache git openssl; \
    case "$TARGETARCH" in \
        amd64) DARCH=x86_64; BARCH=amd64; DSUM="$DOCKER_SHA256_AMD64"; \
            CSUM="$COMPOSE_SHA256_AMD64"; BSUM="$BUILDX_SHA256_AMD64" ;; \
        arm64) DARCH=aarch64; BARCH=arm64; DSUM="$DOCKER_SHA256_ARM64"; \
            CSUM="$COMPOSE_SHA256_ARM64"; BSUM="$BUILDX_SHA256_ARM64" ;; \
        *) echo "updater: no Docker build for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    plugins=/usr/local/libexec/docker/cli-plugins; \
    mkdir -p "$plugins"; \
    wget -q -O /tmp/docker.tgz \
        "https://download.docker.com/linux/static/stable/${DARCH}/docker-${DOCKER_VERSION}.tgz"; \
    echo "$DSUM  /tmp/docker.tgz" | sha256sum -c -; \
    tar -xzf /tmp/docker.tgz -C /usr/local/bin --strip-components=1 docker/docker; \
    wget -q -O "$plugins/docker-compose" \
        "https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-${DARCH}"; \
    echo "$CSUM  $plugins/docker-compose" | sha256sum -c -; \
    wget -q -O "$plugins/docker-buildx" \
        "https://github.com/docker/buildx/releases/download/v${BUILDX_VERSION}/buildx-v${BUILDX_VERSION}.linux-${BARCH}"; \
    echo "$BSUM  $plugins/docker-buildx" | sha256sum -c -; \
    chmod 0755 /usr/local/bin/docker "$plugins/docker-compose" "$plugins/docker-buildx"; \
    rm -f /tmp/docker.tgz; \
    docker --version; docker compose version; docker buildx version

# The bind-mounted repo is owned by the host user, not root-in-container, which
# would trip git's "dubious ownership" guard and abort the pull. This container
# is ephemeral and only ever runs our own install.sh, so trusting any mounted
# checkout is safe and keeps the update hands-off.
RUN git config --system --add safe.directory '*'
