#!/usr/bin/env bash
# Publish a terminal-v* draft release once every installer is on it, without
# making it the repository's "Latest" release (that one is the dashboard's).
#
#   GH_TOKEN=... GH_REPO=owner/repo terminal-publish.sh <tag> <when-complete|final> [partial]
#
# when-complete: run by each platform's build job after its upload. Publishes
#   when all three installers are present, and otherwise exits 0: the job that
#   uploads the last one publishes, so the release does not wait for another
#   runner to free up (a 5-second publish job once sat queued 25 minutes).
# final: run by the workflow's last job. Fails when an installer is missing,
#   unless `partial` is "true".
#
# Publishing goes through the REST API in one request (draft=false with
# make_latest="false"): `gh release edit --draft=false --latest=false` still
# made a terminal release "Latest". The latest release is then read back; if it
# moved, the previous one is made latest again and the script fails loudly.
set -euo pipefail

tag="${1:?usage: terminal-publish.sh <tag> <when-complete|final> [partial]}"
mode="${2:?usage: terminal-publish.sh <tag> <when-complete|final> [partial]}"
partial="${3:-false}"
case "$mode" in when-complete|final) ;; *) echo "::error::unknown mode $mode"; exit 2 ;; esac
case "$tag" in terminal-v*) ;; *) echo "::error::$tag is not a terminal-v* tag"; exit 2 ;; esac

# The names the bundle scripts write, and the ones the in-app updater
# (app/src/autoupdate/github.rs) and the Downloads page look for.
expected="PolarisTerminalSetup.exe PolarisTerminal.dmg PolarisTerminal-x86_64.AppImage"

latest() { gh api "repos/$GH_REPO/releases/latest" --jq .tag_name 2>/dev/null || true; }

# `gh release view` sees drafts, which /releases/tags/{tag} does not.
info="$(gh release view "$tag" --json databaseId,isDraft,assets)"
id="$(jq -r .databaseId <<< "$info")"
if [ "$(jq -r .isDraft <<< "$info")" = false ]; then
    echo "$tag is already published."
    if [ "$(latest)" = "$tag" ]; then
        echo "::error::$tag is the repository's Latest release; it must never be. Make the dashboard's release Latest again."
        exit 1
    fi
    exit 0
fi

# Only an upload that finished and is not empty counts.
present="$(jq -r '.assets[] | select(.state == "uploaded" and .size > 0) | .name' <<< "$info")"
missing=""
for name in $expected; do
    printf '%s\n' "$present" | grep -qxF "$name" || missing="$missing $name"
done
if [ -n "$missing" ]; then
    if [ "$mode" = when-complete ]; then
        echo "$tag still waits for$missing; the job that uploads the last one publishes it."
        exit 0
    fi
    if [ "$partial" != true ]; then
        echo "::error::$tag is missing$missing; it stays a draft that nobody is offered. Re-run the failed job, or run this workflow by hand with publish_partial to publish it without them."
        exit 1
    fi
    echo "::warning::publishing $tag without$missing (publish_partial)"
fi

before="$(latest)"
gh api -X PATCH "repos/$GH_REPO/releases/$id" -F draft=false -f make_latest=false \
    --jq '"published \(.published_at), draft: \(.draft), assets: \([.assets[].name] | join(", "))"'
after="$(latest)"
if [ "$after" != "$before" ]; then
    echo "::error::Publishing $tag moved the repository's Latest release from ${before:-nothing} to ${after:-nothing}."
    if [ -n "$before" ]; then
        previous="$(gh api "repos/$GH_REPO/releases/tags/$before" --jq .id)"
        gh api -X PATCH "repos/$GH_REPO/releases/$previous" -f make_latest=true --jq '"made \(.tag_name) Latest again"'
    fi
    exit 1
fi
echo "Latest is still ${after:-nothing}."
