# Polaris dashboard image. Multi-stage: a full workspace build, then a slim
# runtime that carries only the Next.js standalone output plus the Prisma CLI
# needed to apply migrations on start.
#
# Build context is the dashboard/ monorepo root (see docker-compose.yml, which
# sets `context: ..`). The same image serves both editions; the privileged
# host daemon runs as a separate service (see docker-compose.yml `full` profile).

# ---------------------------------------------------------------------------
# Builder - compile every workspace package and the Next.js app. Two stages:
# `deps` is the installed workspace, which only changes with the lockfile, and
# `builder` is everything after the source tree lands, which changes with every
# commit. Split so CI can keep the first in its layer cache without the second
# (see `ci-cache` below); the layers are the same ones a single stage made.
# ---------------------------------------------------------------------------
# Manifests - the workspace manifests and lockfile `deps` installs from, with
# each member's own `version` set to one constant (docker/neutral-versions.mjs).
# Most lockfile changes on main only raise a member's version, and each one used
# to rerun `npm ci` and export a new dependency layer to the registry cache; now
# the `deps` layer below sees the same input until a dependency really changes.
# The builder's `COPY . .` restores the real files.
FROM node:22-bookworm-slim AS manifests

WORKDIR /build

COPY package.json package-lock.json ./
COPY apps/web/package.json ./apps/web/
COPY apps/calendar/package.json ./apps/calendar/
COPY apps/crm/package.json ./apps/crm/
COPY apps/status-pages/package.json ./apps/status-pages/
COPY apps/finance/package.json ./apps/finance/
COPY apps/hospitality/package.json ./apps/hospitality/
COPY apps/game-servers/package.json ./apps/game-servers/
COPY apps/places/package.json ./apps/places/
# Every workspace manifest, one line each and all of them: a package missing here
# is a package `npm ci` never links into node_modules, so it builds its own output
# and every other package that imports it fails to resolve its types - which is
# what happened, in this image alone, while the same build passed everywhere else.
# `test/build/docker-manifests.test.ts` fails when this list and `packages/` stop
# agreeing, because nothing else notices until an image build breaks.
COPY packages/agent-core/package.json ./packages/agent-core/
COPY packages/agent-runtime/package.json ./packages/agent-runtime/
COPY packages/app-host/package.json ./packages/app-host/
COPY packages/ai-provider/package.json ./packages/ai-provider/
COPY packages/ai-search/package.json ./packages/ai-search/
COPY packages/auth/package.json ./packages/auth/
COPY packages/chat-crypto/package.json ./packages/chat-crypto/
COPY packages/cli/package.json ./packages/cli/
COPY packages/config/package.json ./packages/config/
COPY packages/core/package.json ./packages/core/
COPY packages/core-rs/package.json ./packages/core-rs/
COPY packages/db/package.json ./packages/db/
COPY packages/deploy/package.json ./packages/deploy/
COPY packages/diagrams/package.json ./packages/diagrams/
COPY packages/docker/package.json ./packages/docker/
COPY packages/docx/package.json ./packages/docx/
COPY packages/electron-utils/package.json ./packages/electron-utils/
COPY packages/file-parse/package.json ./packages/file-parse/
COPY packages/font-metrics/package.json ./packages/font-metrics/
COPY packages/genoffice-docs/package.json ./packages/genoffice-docs/
COPY packages/genoffice-markdown/package.json ./packages/genoffice-markdown/
COPY packages/genoffice-pdf/package.json ./packages/genoffice-pdf/
COPY packages/genoffice-slides/package.json ./packages/genoffice-slides/
COPY packages/genoffice-ui/package.json ./packages/genoffice-ui/
COPY packages/hostd-client/package.json ./packages/hostd-client/
COPY packages/i18n/package.json ./packages/i18n/
COPY packages/messaging/package.json ./packages/messaging/
COPY packages/office-layout/package.json ./packages/office-layout/
COPY packages/pdf2docx/package.json ./packages/pdf2docx/
COPY packages/pptx/package.json ./packages/pptx/
COPY packages/pptx-render/package.json ./packages/pptx-render/
COPY packages/project-store/package.json ./packages/project-store/
COPY packages/sdk/package.json ./packages/sdk/
COPY packages/ssh/package.json ./packages/ssh/
COPY packages/storage/package.json ./packages/storage/
COPY packages/ui/package.json ./packages/ui/
COPY packages/vault-crypto/package.json ./packages/vault-crypto/
# Build-only sidecar workspace (services/*). Its manifest must be present or `npm
# ci` fails the lockfile-consistency check, even though the web image never builds
# it - it ships as its own image.
COPY services/edge-guard/package.json ./services/edge-guard/

COPY docker/neutral-versions.mjs /neutral-versions.mjs
RUN node /neutral-versions.mjs

FROM node:22-bookworm-slim AS deps

# No tool reports home from here: Next.js, Vercel, Astro, Wrangler, the
# GitHub CLI, Claude Code and anything else honoring DO_NOT_TRACK.
ENV DO_NOT_TRACK=1 \
    DISABLE_ERROR_REPORTING=1 \
    DISABLE_TELEMETRY=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    VERCEL_TELEMETRY_DISABLED=1 \
    ASTRO_TELEMETRY_DISABLED=1 \
    WRANGLER_SEND_METRICS=false \
    GH_TELEMETRY=false

# openssl lets Prisma detect the right engine (debian-openssl-3.0.x) at generate
# time so the client matches the runner, which also has openssl 3.x on trixie.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Only the manifests and the lockfile, so the `npm ci` layer is cached and
# re-runs ONLY when dependencies change, not on every source edit (the old
# `COPY . .` before install invalidated it on any file change).
COPY --from=manifests /build/ ./

# Dependency patches (patch-package) must be present before install: the root
# `postinstall` runs `patch-package`, which applies patches/*.patch to node_modules
# (e.g. the SMB client's over-broad open access mask). Copied before `npm ci` so the
# fix is baked into the installed dependencies the build then bundles.
COPY patches ./patches

# `npm ci` installs the whole workspace from the committed lockfile, then runs the
# root postinstall (patch-package) to apply patches/.
#
# No BuildKit cache mount here. An update builds this image on the operator's own
# machine, where `docker compose` falls back to the classic builder whenever the
# buildx plugin is absent - and the classic builder rejects `RUN --mount` outright,
# which fails the update with a Docker error and leaves the box on its old build.
# The layer cache already covers the common case: this step only re-runs when the
# lockfile changes, which is exactly when the packages have to be fetched anyway.
RUN npm ci

# The workspace packages, built from their sources alone, so a change to an app
# reuses this layer instead of rebuilding them (about two minutes). The builder's
# `COPY . .` lays the same sources over it; `dist/` is not in the build context,
# so what was built here stays. CI keeps the layer in its cache (`ci-cache`).
FROM deps AS packages
COPY tsconfig.base.json ./
COPY scripts/build-packages.mjs scripts/scope-editor-styles.mjs ./scripts/
COPY packages ./packages
ARG NODE_BUILD_OPTIONS=""
RUN NODE_OPTIONS="$NODE_BUILD_OPTIONS" npm run build:packages

FROM packages AS builder
COPY . .

# Build all packages, then the app. `npm run build` fans out across the
# workspaces, and @polaris/db's own build generates the Prisma client (output:
# packages/db/generated/client) before any package that depends on it starts, so
# a separate `db:generate` step here only ran the generator twice.
# Extra heap for the Next build, passed by CI where the runner has the memory for
# it (the default ~4 GB is what the app build now peaks at). Empty on an
# operator's machine, which keeps Node's own limit for the RAM that box has.
ARG NODE_BUILD_OPTIONS=""
# "1" skips the ESLint pass inside `next build` (next.config.mjs). Passed only by
# dashboard-publish.yml, whose tag waits on dashboard-ci's checks job linting the
# same sources; empty everywhere else, an operator's update included, which lints.
ARG POLARIS_BUILD_SKIP_LINT=""
# "1" skips the type check inside `next build`, for the same reason: passed only
# by dashboard-publish.yml, whose tag waits on dashboard-ci's checks job, which
# generates Next's route types (`next typegen`) and type-checks them with the rest.
ARG POLARIS_BUILD_SKIP_TYPECHECK=""
# No compile cache: this stage starts from an empty .next and nothing keeps it,
# and holding and serializing that cache took the compile from about 8 GB to
# nearly 15 GB - past the 16 GB runner CI builds on (next.config.mjs).
# "1" makes a build without the Rust core's bindings fail instead of shipping
# without them (packages/core-rs/scripts/wasm-assets.mjs). Passed only by
# dashboard-publish.yml, which builds them into the context first
# (.github/actions/core-rs-bindings): `crates/` sits outside this context, so an
# operator's own build has none, and its facades answer with TypeScript.
ARG POLARIS_CORE_RS_REQUIRED=""
# Server action ids are a hash of this key, the file and the export. A key per
# build (Next's default) renames every action on every release, and each open tab
# then fails its next save. So the build uses a fixed one - public, which is why
# the entrypoint replaces it with the deployment's own before anything is served
# (apps/web/boot/action-key.mjs).
RUN NEXT_SERVER_ACTIONS_ENCRYPTION_KEY="cG9sYXJpcy1zZXJ2ZXItYWN0aW9uLWlkcy12MS4uLi4=" \
    NODE_OPTIONS="$NODE_BUILD_OPTIONS" POLARIS_BUILD_COMPILE_CACHE=off POLARIS_CORE_RS_REQUIRED="$POLARIS_CORE_RS_REQUIRED" npm run build -w @polaris/web

# The Rust core's facades as the server loads them: the built package, its one
# dependency, the Node binding for Linux and the check that proves it loads.
# Assembled here and copied into the runner whole, because nothing imports the
# package yet and Next's tracing would leave it out (next.config.mjs keeps it in
# node_modules, so it finds `native/` beside `dist/` once something does).
RUN mkdir -p /build/core-rs-runtime/scripts /build/core-rs-runtime/native /build/core-rs-runtime/node_modules/@noble \
    && cp -r packages/core-rs/package.json packages/core-rs/dist /build/core-rs-runtime/ \
    && cp packages/core-rs/scripts/smoke.mjs packages/core-rs/scripts/wasm-assets.mjs /build/core-rs-runtime/scripts/ \
    && if ls packages/core-rs/native/polaris-core.linux-*.node > /dev/null 2>&1; then cp packages/core-rs/native/polaris-core.linux-*.node /build/core-rs-runtime/native/; fi \
    && cp -r "$(node -p 'require("node:path").dirname(require.resolve("@noble/hashes/sha2.js", { paths: ["packages/core-rs"] }))')" \
        /build/core-rs-runtime/node_modules/@noble/hashes

# Bundle the deploy terminal sidecar into one self-contained CJS file. It runs as
# a separate process alongside the Next server, outside the standalone bundle, so
# its imports (@polaris/hostd-client, @polaris/ssh, ws) must be inlined or they
# resolve to nothing at runtime (the old ERR_MODULE_NOT_FOUND). The optional
# native ws accelerators stay external - ws degrades gracefully without them.
#
# ssh2 stays external too, for a different reason: it reaches for an optional
# native module by a path relative to its own directory, which a bundler cannot
# resolve. It is already in the standalone node_modules (the SFTP driver pulls it
# in), and the sidecar sits under that tree, so the plain require finds it.
RUN node_modules/.bin/esbuild apps/web/ws-server.mjs --bundle --platform=node \
    --format=cjs --external:bufferutil --external:utf-8-validate --external:ssh2 \
    --outfile=apps/web/ws-server.bundle.cjs
# The remote desktop gateway, built the same way. It runs as a service of its
# own so a desktop session outlives the web container; the dashboard copies this
# bundle onto the gateway's volume so an update reaches it without a restart.
RUN node_modules/.bin/esbuild apps/web/desktop-gateway-service.mjs --bundle --platform=node     --format=cjs --external:bufferutil --external:utf-8-validate --external:ssh2     --outfile=apps/web/desktop-gateway-service.bundle.cjs
# The thread that writes the Polaris database copy (lib/backups/sources/
# polaris-snapshot-worker.ts), so a backup's reading, JSON and compression never
# run on the server's event loop. The Next bundle cannot follow a worker file, so
# it is built here and sits beside server.js; the Prisma client it loads is the
# one copied to apps/web/generated below. Without this file the dashboard still
# backs up, on the server's own thread, and says so in its log.
RUN node_modules/.bin/esbuild apps/web/src/lib/backups/sources/polaris-snapshot-worker.ts --bundle --platform=node \
    --format=cjs --outfile=apps/web/backup-snapshot-worker.bundle.cjs

# The standalone tracer omits an app that ships no public/ dir; guarantee the
# directory exists so the runtime COPY below never fails.
RUN mkdir -p /build/apps/web/public

# ---------------------------------------------------------------------------
# Minecraft mods - Polaris login, built from resources/minecraft and served by
# the dashboard to the game servers that switch it on (app/api/minecraft/mod).
# One stage per jar so each layer is reused until its own sources, or the ones
# both share (polaris-common), change. The anti-cheat comes first, since the
# NeoForge mod carries its engine. Each jar is renamed to the file name the
# dashboard serves (MOD_BUILDS in lib/apps/minecraft/polaris-login.ts, which a
# test holds to these lines). The version it reports carries a fingerprint of
# its sources, and is written beside the jar too, so the panel can tell a server
# still running an older build (lib/apps/minecraft/polaris-mod-files.ts).
# ---------------------------------------------------------------------------

# The anti-cheat, for Paper, Purpur, Spigot, Folia and the servers that load
# their plugins, 1.8 to the latest, for NeoForge 1.21.4 and for Forge 1.20.1. The directory is
# GPL-3.0 (resources/minecraft/polaris-anticheat/README.md), so it is its own jar
# and never part of the dashboard. The plugin is served as it is; the NeoForge
# build goes to /nested only, for the mod stage below to carry inside the Polaris
# mod. The Forge build is served as it is, like the plugin. It asks for a newer
# Gradle than the stages below. The version carries a
# fingerprint of its sources, like theirs.
FROM gradle:9.4.1-jdk21 AS minecraft-anticheat

WORKDIR /ac
COPY resources/minecraft/polaris-anticheat/ ./
# Chat moderation's engine, shared with the Polaris mod: the bukkit module reads
# it from ../../polaris-common, which from /ac/bukkit is this folder.
COPY resources/minecraft/polaris-common/src/chat/ /polaris-common/src/chat/
RUN fingerprint="$(find . /polaris-common -type f | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-12)" \
    && POLARIS_AC_COMMIT="$fingerprint" POLARIS_AC_BRANCH=polaris gradle --no-daemon -q :bukkit:build :neoforge:shadowJar :forge:assemble -x test \
    && mkdir -p /out /nested \
    && cp bukkit/build/libs/polarisac-bukkit-*.jar /out/polaris-anticheat-bukkit.jar \
    && printf '%s\n' "$fingerprint" > /out/polaris-anticheat-bukkit.jar.version \
    && cp forge/build/libs/polaris-anticheat-forge-1.20.1.jar /out/polaris-anticheat-forge-1.20.1.jar \
    && printf '%s\n' "$fingerprint" > /out/polaris-anticheat-forge-1.20.1.jar.version \
    && cp neoforge/build/libs/polaris-anticheat-neoforge-1.21.4.jar /nested/ \
    && printf '%s\n' "$fingerprint" > /nested/polaris-anticheat-neoforge-1.21.4.jar.version

FROM gradle:9.2.1-jdk21 AS minecraft-mods

WORKDIR /mods
COPY resources/minecraft/polaris-common/ ./polaris-common/
COPY resources/minecraft/polaris-neoforge/ ./polaris-neoforge/
# The anti-cheat engine rides inside it (polaris-neoforge/build.gradle); the
# fingerprint of its sources, written beside it, is part of this one's.
COPY --from=minecraft-anticheat /nested/ ./polaris-anticheat/
RUN cd /mods/polaris-neoforge \
    && version="$(sed -n 's/^mod_version=//p' gradle.properties)+$(cd /mods && find polaris-neoforge polaris-common polaris-anticheat -type f ! -name '*.jar' | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-12)" \
    && gradle --no-daemon -q build -Pmod_version="$version" -Panticheat_jar=/mods/polaris-anticheat/polaris-anticheat-neoforge-1.21.4.jar \
    && mkdir -p /out \
    && cp "build/libs/polaris-$version.jar" /out/polaris-neoforge-1.21.4.jar \
    && printf '%s\n' "$version" > /out/polaris-neoforge-1.21.4.jar.version

# The same login as a plugin, for Paper, Purpur and Spigot.
FROM gradle:9.2.1-jdk21 AS minecraft-plugins

WORKDIR /mods
COPY resources/minecraft/polaris-common/ ./polaris-common/
COPY resources/minecraft/polaris-paper/ ./polaris-paper/
RUN cd /mods/polaris-paper \
    && version="$(sed -n 's/^mod_version=//p' gradle.properties)+$(cd /mods && find polaris-paper polaris-common -type f | LC_ALL=C sort | xargs sha256sum | sha256sum | cut -c1-12)" \
    && gradle --no-daemon -q build -Pmod_version="$version" \
    && mkdir -p /out \
    && cp "build/libs/polaris-$version.jar" /out/polaris-paper.jar \
    && printf '%s\n' "$version" > /out/polaris-paper.jar.version

# Symbiote (resources/minecraft/symbiote/README.md), a mod Polaris carries for the
# operator: NeoForge 1.21.4, loaded by the server and by every player's game, so
# the one file is served to both (apps/game-servers/src/lib/minecraft/symbiote.ts).
# Its own stage, reused until its sources change.
FROM gradle:9.2.1-jdk21 AS minecraft-symbiote

WORKDIR /symbiote
COPY resources/minecraft/symbiote/ ./
RUN version="$(sed -n 's/^mod_version=//p' gradle.properties)" \
    && gradle --no-daemon -q build \
    && mkdir -p /out \
    && cp "build/libs/symbiote-$version.jar" /out/symbiote-neoforge-1.21.4.jar

# ---------------------------------------------------------------------------
# App bundles - every installable app built into the bundle a server that
# installs it downloads (packages/app-host/bundler), including what an app ships
# besides code: Game servers carries the login mod's jars built above.
#
# The image keeps only the index: which bundle, by digest, belongs to this build.
# CI publishes the bundles next to the image and the dashboard fetches them from
# there, checking each against this index. An image built on the operator's own
# machine (the "build" update source) has nothing published for it, so by
# default it carries its bundles inside and the dashboard unpacks them from
# there instead. CI passes POLARIS_APP_BUNDLES=publish.
# ---------------------------------------------------------------------------
FROM builder AS app-bundles-build

COPY --from=minecraft-mods /out ./apps/game-servers/.assets/minecraft-mods
COPY --from=minecraft-plugins /out ./apps/game-servers/.assets/minecraft-mods
COPY --from=minecraft-anticheat /out ./apps/game-servers/.assets/minecraft-mods
COPY --from=minecraft-symbiote /out ./apps/game-servers/.assets/minecraft-mods
ARG POLARIS_APP_BUNDLES=embed
# The commit the bundles were built from, on their published manifests only
# (never inside a bundle, so an app that did not change keeps its digest).
ARG POLARIS_BUILD_SHA=""
RUN POLARIS_BUILD_SHA="$POLARIS_BUILD_SHA" node packages/app-host/bundler/build.mjs /build/app-bundles \
    && mkdir -p /build/app-bundles-image \
    && cp /build/app-bundles/index.json /build/app-bundles-image/ \
    && if [ "$POLARIS_APP_BUNDLES" = "embed" ]; then cp /build/app-bundles/*.zip /build/app-bundles-image/; fi

# What CI publishes beside the image, exported from the same build
# (`--target app-bundles --output type=local`) so the digests the image names are
# the digests of the files published.
FROM scratch AS app-bundles
COPY --from=app-bundles-build /build/app-bundles /

# The integrity manifest of this build: the digest of every file of code the
# web server serves (scripts/integrity-manifest.mjs). CI exports this stage
# (`--target integrity --output type=local`), signs the file and publishes it
# where the browser extension and the desktop app look for it (docs/integrity.md).
# From the builder layer the image copies `.next/static` and `public` out of, so
# the digests are of the files the image serves.
FROM builder AS integrity-build
ARG POLARIS_BUILD_SHA=""
RUN node scripts/integrity-manifest.mjs apps/web /build/integrity/manifest.json "$POLARIS_BUILD_SHA"

FROM scratch AS integrity
COPY --from=integrity-build /build/integrity /

# ---------------------------------------------------------------------------
# zsign - signs the iPhone app with the operator's own Apple certificate
# (apps/web/src/lib/ios-install/signer.ts). https://github.com/zhlynn/zsign,
# MIT, the release binaries pinned by checksum. Downloaded with Node and picked
# with `uname`, so it builds with the classic builder too.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS zsign

ARG ZSIGN_VERSION=1.1.3
RUN case "$(uname -m)" in \
        x86_64) arch=x86_64; sum=e384af9432a86d72262436f6df32c39d4193a31fcde5349f1ac6c3c293c8b8b2 ;; \
        aarch64) arch=aarch64; sum=cc6f82b351c2f2e136cb08119a50546d8fff797e7d9dda9c0c307ba059dff7e8 ;; \
        *) echo "no zsign build for $(uname -m)" >&2; exit 1 ;; \
    esac \
    && node -e 'fetch(process.argv[1]).then(async (r) => { if (!r.ok) throw new Error(r.status); require("fs").writeFileSync("/tmp/zsign.tar.gz", Buffer.from(await r.arrayBuffer())); })' \
        "https://github.com/zhlynn/zsign/releases/download/v${ZSIGN_VERSION}/zsign-linux-${arch}.tar.gz" \
    && echo "$sum  /tmp/zsign.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/zsign.tar.gz -C /usr/local/bin zsign

# ---------------------------------------------------------------------------
# Runner - minimal runtime. Non-root, only the standalone server + migrations.
# `runtime-base` is the system packages and the Prisma CLI, which do not change
# from one commit to the next; `runner` adds this build's output on top.
# ---------------------------------------------------------------------------
# Debian 13. Its 12 still ships util-linux, glibc, curl and libxml2 with
# vulnerabilities it has no fix for, and the image scans flag every one.
FROM node:22-trixie-slim AS runtime-base

# No tool reports home from here: Next.js, Vercel, Astro, Wrangler, the
# GitHub CLI, Claude Code and anything else honoring DO_NOT_TRACK.
ENV DO_NOT_TRACK=1 \
    DISABLE_ERROR_REPORTING=1 \
    DISABLE_TELEMETRY=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    VERCEL_TELEMETRY_DISABLED=1 \
    ASTRO_TELEMETRY_DISABLED=1 \
    WRANGLER_SEND_METRICS=false \
    GH_TELEMETRY=false

ENV NODE_ENV=production \
    # Next standalone server binds these; 0.0.0.0 so the proxy can reach it.
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    # SMB (NTLM) auth needs MD4, which OpenSSL 3 gates behind the legacy provider;
    # without this the SMB client throws ERR_OSSL_EVP_UNSUPPORTED as an uncaught
    # exception and takes the whole web process down.
    NODE_OPTIONS=--openssl-legacy-provider \
    # Name lookups run on libuv's thread pool, four threads by default. With the
    # internet down each outside lookup hangs ~10 s, and four of them stall every
    # other lookup (localhost too), file read and hash behind them. Set here, in
    # the image, so an existing install gets it from the Update button.
    UV_THREADPOOL_SIZE=64

# openssl for the Prisma engines; ca-certificates for TLS to Postgres; smbclient
# so Polaris can enumerate and reach SMB shares (e.g. a UniFi UNAS) itself -
# the user never has to install or run smbclient on the host.
# git + tar let the Deploy app build applications from a public git repository
# (clone + tar the context, then build it on the target).
#
# Then git's Perl and its manual go. Debian makes git depend on Perl for the few
# commands written in it (send-email, svn, the old interactive add), and none of
# them runs here: this image only clones, fetches, checks out and reads HEAD,
# which are all compiled. Perl and its libraries were a share of the image's
# reported vulnerabilities, none with a fix. perl-base stays - Debian itself
# needs it. Removed through dpkg so the package list the scanners read agrees
# they are gone; nothing installs a package in this image afterwards. libcurl
# (git's https transport) and smbclient's libraries stay: cloning and listing
# shares run on them. Most of what the scans still report on this image (libcurl,
# krb5, libsasl2, libxml2, libldap) arrives with those two, and Debian has no fix
# for it yet; neither has a replacement that clones a pinned commit or lists a
# server's shares, so the fixes come in through the upgrade below when Debian
# ships them.
#
# POLARIS_OS_REFRESH is changed by CI once a week (dashboard-publish.yml). It is
# what makes this layer run again: CI keeps it in a registry layer cache, and
# without a new value the upgrade stayed whatever it was the day the base image
# last moved.
ARG POLARIS_OS_REFRESH=""
RUN echo "packages as of ${POLARIS_OS_REFRESH:-this build}" \
    && apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends openssl ca-certificates smbclient git tar iputils-ping \
    && dpkg --purge --force-depends git-man liberror-perl perl libperl5.40 perl-modules-5.40 \
    && git --version \
    && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*

# Prisma CLI, pinned to the version used by @polaris/db, so `migrate deploy`
# in the entrypoint matches the generated client and committed migrations.
# Then npm, yarn and corepack go: nothing at runtime calls them (the CLI is run
# by node directly), and they are where the image's fixable vulnerabilities
# were - npm's own bundled undici among them.
RUN npm install -g prisma@6.2.1 && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

# ---------------------------------------------------------------------------
# What CI keeps in its registry layer cache: every stage whose layers outlive the
# commit - the installed workspace, the runtime's system packages and Prisma CLI,
# and the Minecraft jars - and none of the ones rebuilt by every commit. Exported
# with `--target ci-cache` and `mode=max` (dashboard-publish.yml), which writes
# the layers of every stage this one copies from. Exporting the image's own graph
# instead also wrote the multi-gigabyte compile and compile-cache layers, which no
# later build can hit, and compressing them took five minutes of every publish.
# Nothing else builds it, and it is not the last stage, so a plain build of this
# file still produces the runner.
# ---------------------------------------------------------------------------
FROM scratch AS ci-cache
COPY --from=deps /build/package-lock.json /deps/
COPY --from=packages /build/packages/core/package.json /packages/
COPY --from=runtime-base /usr/lib/os-release /runtime-base/
COPY --from=minecraft-mods /out /minecraft-mods/
COPY --from=minecraft-plugins /out /minecraft-plugins/
COPY --from=minecraft-anticheat /out /minecraft-anticheat/
COPY --from=minecraft-symbiote /out /minecraft-symbiote/

FROM runtime-base AS runner

# Signs the iPhone app; running it once proves it loads on this base.
COPY --from=zsign /usr/local/bin/zsign /usr/local/bin/zsign
RUN zsign -v

# Commit this image was built from, passed by CI. Surfaced by the update checker
# so the dashboard can report how far behind the release branch it is.
#
# Declared here, after the system packages and the Prisma CLI, not above them: a
# build argument is part of the cache key of every RUN after it, and this one
# changes with every commit. Declared first, it rebuilt those two layers - over
# 400 MB - on every build, and every Update downloaded them again for nothing.
ARG POLARIS_BUILD_SHA=""
ENV POLARIS_BUILD_SHA=$POLARIS_BUILD_SHA

WORKDIR /app

# Next standalone (monorepo layout) emits a tree rooted at the workspace root:
#   apps/web/.next/standalone/apps/web/server.js   <- entry
#   apps/web/.next/standalone/node_modules         <- traced deps
# Copying the standalone root to /app preserves that structure.
COPY --from=builder --chown=node:node /build/apps/web/.next/standalone ./
# Static assets and public/ are not part of the traced standalone bundle.
COPY --from=builder --chown=node:node /build/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /build/apps/web/public ./apps/web/public

# The deploy terminal sidecar, bundled into a single self-contained CJS file in
# the builder stage. server.js does not import it, so Next's output tracing omits
# it; the bundle inlines every dependency, so no node_modules copy is needed.
COPY --from=builder --chown=node:node /build/apps/web/boot ./apps/web/boot
COPY --from=builder --chown=node:node /build/apps/web/ws-server.bundle.cjs ./apps/web/ws-server.bundle.cjs
COPY --from=builder --chown=node:node /build/apps/web/desktop-gateway-service.bundle.cjs ./apps/web/desktop-gateway-service.bundle.cjs
COPY --from=builder --chown=node:node /build/apps/web/backup-snapshot-worker.bundle.cjs ./apps/web/backup-snapshot-worker.bundle.cjs

# Which app bundle belongs to this build (and, built here, the bundles themselves).
COPY --from=app-bundles-build --chown=node:node /build/app-bundles-image ./app-bundles

# The Rust core's facades and their Node binding (assembled in the builder), at
# the path workspace packages take in the standalone tree, linked into
# node_modules as tracing would link it. Then the binding is loaded, here, by
# this image's own Node on this image's own system: one that is there and does
# not load, or answers differently from TypeScript, fails the build. With none
# for this platform the check says so and passes - unless CI asked for it.
COPY --from=builder --chown=node:node /build/core-rs-runtime ./packages/core-rs
ARG POLARIS_CORE_RS_REQUIRED=""
RUN mkdir -p node_modules/@polaris \
    && if [ ! -e node_modules/@polaris/core-rs ]; then ln -s ../../packages/core-rs node_modules/@polaris/core-rs; fi \
    && POLARIS_CORE_RS_REQUIRED="$POLARIS_CORE_RS_REQUIRED" node node_modules/@polaris/core-rs/scripts/smoke.mjs --native

# Schema + migrations so the entrypoint can run `prisma migrate deploy`.
COPY --from=builder --chown=node:node /build/packages/db/prisma ./packages/db/prisma

# Prisma's client gets bundled INTO the Next server output, so at runtime it
# looks for its query engine next to the bundle, under apps/web - not in
# node_modules. It searches apps/web/generated/client and apps/web/.next/server
# (confirmed from the "engine-not-found" error). Place the generated client and
# its .node engine in both, or every database query 500s.
COPY --from=builder --chown=node:node /build/packages/db/generated ./apps/web/generated
COPY --from=builder --chown=node:node /build/packages/db/generated/client/*.node ./apps/web/.next/server/

COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

# The polaris CLI inside the container: `docker exec polaris-web-1 polaris setup`
# reads POLARIS_SETUP_TOKEN from the container env.
COPY cli/polaris /usr/local/bin/polaris
RUN chmod +x /usr/local/bin/polaris && ln -sf /usr/local/bin/polaris /usr/local/bin/plr

# The persistent data dir (backups, etc.) must be writable by the unprivileged
# runtime user. Create and own it here so a fresh named volume inherits node's
# ownership; the backup service still falls back to a temp dir if a bind mount
# overrides this with root ownership.
RUN mkdir -p /var/lib/polaris /dynamic /call-keys /desktop-gateway && chown -R node:node /var/lib/polaris /dynamic /call-keys /desktop-gateway

# Where the mDNS responder publishes the host's LAN address. Created and owned
# here as well as in the responder's image: Docker seeds a fresh named volume
# from whichever container mounts it first, and a root-owned mountpoint would
# leave the responder unable to write the address at all.
RUN mkdir -p /run/polaris-host && chown -R node:node /run/polaris-host

# Where the firewall's address list is published for the edge guard to read. Same
# reasoning as above, and the same failure when it is missing: the mountpoint is
# created root-owned, the volume seeds from it, and every publish from this
# container - which runs as node - dies on EACCES. That failure is caught and
# logged rather than fatal, so what it produces is a guard enforcing whatever list
# it last managed to read (on a volume this new, none at all) for as long as nobody
# reads the logs. Created in the guard's image too, since a fresh volume seeds from
# whichever container mounts it first.
RUN mkdir -p /edge-intel && chown -R node:node /edge-intel

# Run as the unprivileged `node` user shipped with the base image. Everything
# under /app arrived owned by it (`COPY --chown` above) rather than being walked
# afterwards: `chown -R` rewrites the metadata of every file it touches, which
# copies the whole tree up into a second layer and ships two of everything. The
# vision image failed to pull on overlayfs over exactly that duplicate.
USER node

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
