#!/usr/bin/env bash
# Replaces files on a release that is already being read: release-upload.sh TAG FILE...
#
# `gh release upload --clobber` deletes the published file before it sends the
# new one, so one failed request leaves the release without it until the next
# publish. Every file is tried again until it is there.
set -euo pipefail

tag="$1"
shift
wait="${RELEASE_UPLOAD_WAIT:-5}"
for file in "$@"; do
    for try in 1 2 3 4 5 6; do
        if gh release upload "$tag" -R "${GH_REPO:-$GITHUB_REPOSITORY}" --clobber "$file"; then
            continue 2
        fi
        echo "Upload $try of $file failed." >&2
        sleep "$((wait * try))"
    done
    echo "::error::$file could not be put on the $tag release." >&2
    exit 1
done
