#!/bin/sh
# Build the Go programs Polaris ships inside its images from their tagged
# sources, with one Go toolchain and the patched libraries listed below.
#
#   build.sh <tool>...    tools: docker compose buildx headscale blocky
#
# Each tool's released binary was compiled by its project with whatever Go and
# library versions that release locked, and the image scans flag both: the Go
# standard library of an older toolchain, and libraries such as golang.org/x/net,
# go-jose, chi, klauspost/compress, moby/go-archive and OpenTelemetry that the
# project has not moved yet. Built here, every one gets the toolchain of the
# image this runs in (the `golang:` line of the Dockerfile) and the versions in
# BUMPS, without waiting for a new release.
#
# Sources are cloned at a tag and checked against the commit pinned here, so a
# moved tag fails the build instead of changing what ships. The project's own
# go.mod is never edited: the bumps go into a copy passed with -modfile, so the
# checkout stays clean and Go stamps the binary with the release's own version
# (headscale reads it back to guard its database against downgrades).
#
# Cross-compiles for TARGETARCH (amd64 or arm64) and writes the binaries to OUT.
# The bumps only raise a library the tool already uses; one it does not use is
# left out rather than added.
set -eu

OUT=${OUT:-/out}
TARGETARCH=${TARGETARCH:-amd64}

# Moving a version is editing these lines and the commit next to them, which is
# what the tag resolves to (`git ls-remote <repo> refs/tags/<tag>^{}`).
#   name       repository                          tag        commit
TOOLS="
docker     https://github.com/docker/cli          v29.10.2   57d3ebd50e85d419aea23dcbab0d012e0863e930
compose    https://github.com/docker/compose      v5.8.1     60046ef6022f64924562cb01806aaee0353ea5a1
buildx     https://github.com/docker/buildx       v0.39.1    334b63fe2bb0f0e89a8fd067704a0d113f57ec25
headscale  https://github.com/juanfont/headscale  v0.29.8    5aeae67c551d681f79e14be45eddac093c604de8
blocky     https://github.com/0xERR0R/blocky      v0.38.0    b8176d2cfef0a3b8db4404c1a98432c66c3b1ba1
"

# Library floors, each a release published on the Go module proxy. Raised only
# where the tool already requires the module.
BUMPS="
golang.org/x/net@v0.65.0
golang.org/x/crypto@v0.61.0
github.com/go-jose/go-jose/v4@v4.1.9
github.com/go-chi/chi/v5@v5.5.0
github.com/klauspost/compress@v1.20.5
github.com/moby/go-archive@v0.3.3
go.opentelemetry.io/otel@v1.48.0
go.opentelemetry.io/otel/trace@v1.48.0
go.opentelemetry.io/otel/metric@v1.48.0
go.opentelemetry.io/otel/sdk@v1.48.0
go.opentelemetry.io/otel/sdk/metric@v1.48.0
go.opentelemetry.io/otel/exporters/otlp/otlptrace@v1.48.0
go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc@v1.48.0
go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp@v1.48.0
go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetricgrpc@v1.48.0
go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp@v1.48.0
go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp@v0.73.0
go.opentelemetry.io/contrib/instrumentation/net/http/httptrace/otelhttptrace@v0.73.0
go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc@v0.73.0
"

die() {
    echo "go-tools: $*" >&2
    exit 1
}

# The row of TOOLS for $1, as "repository tag commit".
tool_row() {
    echo "$TOOLS" | awk -v name="$1" '$1 == name { print $2, $3, $4 }'
}

# Clone $2 at tag $3 into $1 and make sure it is commit $4.
checkout() {
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$3" "$2" "$1"
    head=$(git -C "$1" rev-parse HEAD)
    [ "$head" = "$4" ] || die "$2 $3 is $head, expected $4"
}

# Write the -modfile copy of $2 (go.mod or vendor.mod) in source tree $1 to
# $3.mod/$3.sum, with every bump that applies.
modfile() {
    src=$1 mod=$2 alt=$3
    cp "$src/$mod" "$alt.mod"
    sum="$src/${mod%.mod}.sum"
    if [ -f "$sum" ]; then cp "$sum" "$alt.sum"; else : > "$alt.sum"; fi
    used=$(cd "$src" && go list -mod=mod -modfile="$alt.mod" -m all | awk '{ print $1 }')
    wanted=""
    for bump in $BUMPS; do
        if echo "$used" | grep -qx "${bump%@*}"; then wanted="$wanted $bump"; fi
    done
    if [ -n "$wanted" ]; then
        # shellcheck disable=SC2086 # one argument per bump
        (cd "$src" && go get -modfile="$alt.mod" $wanted)
    fi
}

build_tool() {
    name=$1
    row=$(tool_row "$name")
    [ -n "$row" ] || die "unknown tool $name"
    set -- $row
    repo=$1 tag=$2 commit=$3
    src="$WORK/$name"
    checkout "$src" "$repo" "$tag" "$commit"
    version=${tag#v}
    alt="$WORK/$name"
    case "$name" in
        docker)
            # The CLI keeps its module file as vendor.mod; Go still needs a go.mod
            # to find the module root, and the version comes from -X below.
            cp "$src/vendor.mod" "$src/go.mod"
            modfile "$src" vendor.mod "$alt"
            pkg=./cmd/docker
            ldflags="-s -w -X github.com/docker/cli/cli/version.Version=$version -X github.com/docker/cli/cli/version.GitCommit=$(echo "$commit" | cut -c1-7) -X github.com/docker/cli/cli/version.PlatformName=Docker"
            ;;
        compose)
            modfile "$src" go.mod "$alt"
            pkg=./cmd
            name=docker-compose
            ldflags="-s -w -X github.com/docker/compose/v5/internal.Version=$tag"
            ;;
        buildx)
            modfile "$src" go.mod "$alt"
            pkg=./cmd/buildx
            name=docker-buildx
            ldflags="-s -w -X github.com/docker/buildx/version.Version=$tag -X github.com/docker/buildx/version.Revision=$commit -X github.com/docker/buildx/version.Package=github.com/docker/buildx"
            ;;
        headscale)
            modfile "$src" go.mod "$alt"
            pkg=./cmd/headscale
            ldflags="-s -w"
            ;;
        blocky)
            modfile "$src" go.mod "$alt"
            pkg=.
            ldflags="-s -w -X github.com/0xERR0R/blocky/util.Version=$tag -X github.com/0xERR0R/blocky/util.Architecture=$TARGETARCH"
            ;;
    esac
    (cd "$src" && CGO_ENABLED=0 GOOS=linux GOARCH="$TARGETARCH" \
        go build -mod=mod -modfile="$alt.mod" -trimpath -ldflags "$ldflags" -o "$OUT/$name" "$pkg")
    if [ "$name" = headscale ]; then
        stamped=$(go version -m "$OUT/$name" | awk '$1 == "mod" { print $3 }')
        modified=$(go version -m "$OUT/$name" | awk '$1 == "build" && $2 ~ /^vcs\.modified=/ { sub(/^vcs\.modified=/, "", $2); print $2 }')
        [ "$stamped" = "$tag" ] || die "headscale is stamped ${stamped:-without a version}, expected $tag"
        [ "$modified" = false ] || die "headscale was built from a modified checkout"
    fi
    echo "go-tools: built $name $tag with $(go env GOVERSION) for linux/$TARGETARCH"
}

[ "$#" -gt 0 ] || die "usage: build.sh <tool>..."
case "$TARGETARCH" in
    amd64 | arm64) ;;
    *) die "no build for $TARGETARCH" ;;
esac
command -v git >/dev/null || die "git is required"
mkdir -p "$OUT"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
for tool in "$@"; do build_tool "$tool"; done
