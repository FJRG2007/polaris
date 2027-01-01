#!/usr/bin/env bash
# Publish each library whose version is not on the registry yet, polar first.
# Trusted publishing only: no token is read. While the organization or a trusted
# publisher does not exist the package is skipped with a notice, not a failure.
set -euo pipefail
cd "$(dirname "$0")/.."

node scripts/release-manifest.mjs sdk ai-sdk react

for folder in polar sdk ai-sdk react; do
    name=$(node -p "require('./$folder/package.json').name")
    version=$(node -p "require('./$folder/package.json').version")

    if [ -n "$(npm view "$name@$version" version 2>/dev/null || true)" ]; then
        echo "$name@$version is already published."
        continue
    fi
    # A trusted publisher is set on a package's own page, so the first version is published by hand.
    if [ -z "$(npm view "$name" name 2>/dev/null || true)" ]; then
        echo "::notice::$name is not on npm yet. Publish it once by hand, then add this workflow as its trusted publisher."
        continue
    fi
    if [ "$folder" != polar ]; then
        needed=$(node -p "require('./$folder/package.json').dependencies?.['@onpolaris/polar'] ?? ''")
        if [ -n "$needed" ] && [ -z "$(npm view "@onpolaris/polar@$needed" version 2>/dev/null || true)" ]; then
            echo "::notice::$name@$version waits for @onpolaris/polar@$needed."
            continue
        fi
    fi

    log=$(mktemp)
    if (cd "$folder" && npm publish --access public) >"$log" 2>&1; then
        cat "$log"
        # The next package asks the registry for this one.
        for _ in 1 2 3 4 5 6; do
            [ -n "$(npm view "$name@$version" version 2>/dev/null || true)" ] && break
            sleep 10
        done
    elif grep -Eq "ENEEDAUTH|E401|E403|E404" "$log"; then
        cat "$log"
        echo "::notice::$name@$version was not published: npm does not trust this workflow for it yet."
    else
        cat "$log"
        exit 1
    fi
done
