#!/usr/bin/env bash
# Publish the installable apps' bundles next to the dashboard image, and name
# the ones the latest dashboard uses.
#
#   app-bundles.sh push <dir>      upload every bundle in <dir> (the Dockerfile's
#                                  `app-bundles` stage), untagged, by digest
#   app-bundles.sh tag <json> [image-app]
#                                  tag each bundle `latest-app-<id>` (or
#                                  `image-app-<id>`); <json> is
#                                  {"<id>": "<manifest digest>", ...}
#   app-bundles.sh keep-image <ids>
#                                  before an app-only publish moves
#                                  `latest-app-<id>`: make sure the bundle the
#                                  dashboard image names is still tagged
#                                  `image-app-<id>`; <ids> is ["<id>", ...]
#   app-bundles.sh worlds <dir>    publish every Minecraft world in <dir>
#                                  (resources/minecraft-worlds) as an artifact of
#                                  its own, tagged `minecraft-world-<name>-<sha12>`
#
# A bundle is an OCI artifact in the dashboard's own package: the zip as its one
# layer, under the manifest the bundler wrote (so its digest is the one the image
# names). The dashboard downloads the zip by digest and checks it against the
# index built into the image; nothing here is trusted by the dashboard beyond
# being the bytes that hash to that digest.
#
# Pushed untagged first, like the image, and tagged by the same job that moves
# `latest`: ghcr-prune.yml keeps what `latest` and the `latest-app-*` and
# `image-app-*` tags name, plus anything pushed in the last hour, and deletes the
# rest.
#
# Two tags per app, because an app can be published without the dashboard
# (docs/addons-delivery.md): `latest-app-<id>` is the newest build of the app,
# which an installed app updates to, and `image-app-<id>` is the build the
# `latest` dashboard image names by digest, which a server installing the app
# for the first time downloads. A full publish moves both to the same bundle; an
# app-only publish moves only the first, and the second keeps the image's bundle
# from being pruned while that image is still the one every install pulls.
#
# The worlds are kept out of the Game servers bundle so installing it does not
# carry them: a dashboard downloads one only when a server is created on that
# map (apps/game-servers/src/lib/minecraft/map-store.ts), by the sha256 its
# catalog names, which is the blob's digest here. The tag names the content, so
# it never moves; it is what keeps the blob from being pruned.
#
# Needs REGISTRY_USER and REGISTRY_TOKEN (a token that can write the package).

set -euo pipefail

REGISTRY=ghcr.io
REPOSITORY=${APP_BUNDLES_REPOSITORY:-fjrg2007/polaris-dashboard}
API="https://$REGISTRY/v2/$REPOSITORY"
MANIFEST_TYPE=application/vnd.oci.image.manifest.v1+json

token=$(curl -fsS -u "$REGISTRY_USER:$REGISTRY_TOKEN" \
    "https://$REGISTRY/token?service=$REGISTRY&scope=repository:$REPOSITORY:pull,push" | jq -r .token)
[ -n "$token" ] && [ "$token" != null ] || { echo "no registry token"; exit 1; }
auth="Authorization: Bearer $token"

sha() { echo "sha256:$(sha256sum "$1" | cut -d' ' -f1)"; }

# Upload a file as a blob unless the registry already has it.
push_blob() {
    local file=$1 digest=$2 location separator
    # -s without -S: a blob the registry does not have yet is the ordinary case.
    if curl -fs -o /dev/null -I -H "$auth" "$API/blobs/$digest"; then
        echo "  $digest already published"
        return 0
    fi
    location=$(curl -fsS -X POST -D - -o /dev/null -H "$auth" "$API/blobs/uploads/" \
        | tr -d '\r' | sed -n 's/^[Ll]ocation: //p')
    [ -n "$location" ] || { echo "the registry gave no upload address"; return 1; }
    case "$location" in http*) ;; *) location="https://$REGISTRY$location" ;; esac
    case "$location" in *\?*) separator='&' ;; *) separator='?' ;; esac
    curl -fsS -o /dev/null -X PUT -H "$auth" -H "Content-Type: application/octet-stream" \
        --data-binary "@$file" "$location${separator}digest=$digest"
    echo "  uploaded $digest"
}

put_manifest() {
    curl -fsS -o /dev/null -X PUT -H "$auth" -H "Content-Type: $MANIFEST_TYPE" \
        --data-binary "@$1" "$API/manifests/$2"
}

push() {
    local dir=$1 empty id file digest manifest
    empty=$(mktemp)
    printf '{}' > "$empty"
    push_blob "$empty" "$(sha "$empty")"
    for id in $(jq -r '.apps | keys[]' "$dir/index.json"); do
        echo "$id"
        file="$dir/$(jq -r --arg id "$id" '.apps[$id].file' "$dir/index.json")"
        digest=$(jq -r --arg id "$id" '.apps[$id].digest' "$dir/index.json")
        manifest=$(jq -r --arg id "$id" '.apps[$id].manifest' "$dir/index.json")
        # The bytes the image names, or nothing is published.
        [ "$(sha "$file")" = "$digest" ] || { echo "$file is not $digest"; exit 1; }
        [ "$(sha "$dir/$id.oci.json")" = "$manifest" ] || { echo "$id.oci.json is not $manifest"; exit 1; }
        push_blob "$file" "$digest"
        put_manifest "$dir/$id.oci.json" "$manifest"
        echo "  published $manifest"
    done
    rm -f "$empty"
}

tag() {
    local list=$1 prefix=${2:-latest-app} id digest body
    case "$prefix" in latest-app|image-app) ;; *) echo "unknown tag prefix $prefix"; exit 2 ;; esac
    body=$(mktemp)
    for id in $(jq -r 'keys[]' <<<"$list"); do
        digest=$(jq -r --arg id "$id" '.[$id]' <<<"$list")
        curl -fsS -H "$auth" -H "Accept: $MANIFEST_TYPE" -o "$body" "$API/manifests/$digest"
        [ "$(sha "$body")" = "$digest" ] || { echo "the registry answered something else for $digest"; exit 1; }
        put_manifest "$body" "$prefix-$id"
        echo "$prefix-$id -> $digest"
    done
    rm -f "$body"
}

# The HTTP status the registry answers for a manifest, its body in $2.
manifest_status() {
    curl -sS -o "$2" -w '%{http_code}' -H "$auth" -H "Accept: $MANIFEST_TYPE" "$API/manifests/$1"
}

# A dashboard published before `image-app-*` existed named its bundles only by
# `latest-app-*`, and nothing but a full publish has moved that tag since: so
# where `image-app-<id>` is missing, the bundle under `latest-app-<id>` is the
# one the image names, and it is copied there before anything moves it.
keep_image() {
    local ids=$1 id body status
    body=$(mktemp)
    for id in $(jq -r '.[]' <<<"$ids"); do
        [[ "$id" =~ ^[a-z][a-z0-9-]{0,63}$ ]] || { echo "$id is not an app id"; exit 1; }
        status=$(manifest_status "image-app-$id" "$body")
        case "$status" in
            200) echo "image-app-$id already names the image's bundle"; continue ;;
            404) ;;
            *) echo "the registry answered $status for image-app-$id"; exit 1 ;;
        esac
        status=$(manifest_status "latest-app-$id" "$body")
        case "$status" in
            200) put_manifest "$body" "image-app-$id"; echo "image-app-$id -> $(sha "$body")" ;;
            404) echo "latest-app-$id was never published: no image bundle to keep" ;;
            *) echo "the registry answered $status for latest-app-$id"; exit 1 ;;
        esac
    done
    rm -f "$body"
}

WORLD_TYPE=application/vnd.polaris.minecraft-world.v1+zip

worlds() {
    local dir=$1 empty file name digest hex size manifest
    empty=$(mktemp)
    printf '{}' > "$empty"
    push_blob "$empty" "$(sha "$empty")"
    manifest=$(mktemp)
    for file in "$dir"/*.zip; do
        name=$(basename "$file" .zip)
        # A map's resource pack is a few kilobytes and stays in the bundle.
        case "$name" in *-resources) continue ;; esac
        digest=$(sha "$file")
        hex=${digest#sha256:}
        size=$(stat -c %s "$file")
        echo "$name"
        push_blob "$file" "$digest"
        jq -cn --arg config "$(sha "$empty")" --arg digest "$digest" --argjson size "$size"             --arg type "$WORLD_TYPE" --arg title "$name.zip" '{
                schemaVersion: 2,
                mediaType: "application/vnd.oci.image.manifest.v1+json",
                artifactType: $type,
                config: { mediaType: "application/vnd.oci.empty.v1+json", digest: $config, size: 2 },
                layers: [{ mediaType: "application/zip", digest: $digest, size: $size,
                           annotations: { "org.opencontainers.image.title": $title } }]
            }' | tr -d '
' > "$manifest"
        put_manifest "$manifest" "minecraft-world-$name-${hex:0:12}"
        echo "  minecraft-world-$name-${hex:0:12} -> $digest"
    done
    rm -f "$empty" "$manifest"
}

case "${1:-}" in
    push) push "$2" ;;
    tag) tag "$2" "${3:-latest-app}" ;;
    keep-image) keep_image "$2" ;;
    worlds) worlds "$2" ;;
    *) echo "usage: $0 push <dir> | tag <json> [image-app] | keep-image <ids> | worlds <dir>"; exit 2 ;;
esac
