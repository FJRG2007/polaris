#!/usr/bin/env bash
# A fingerprint of everything the dashboard's suites read, for recording a pass
# against (.github/actions/ci-pass). Built from git's own content hashes of the
# committed trees, so the same files give the same value on any branch and any
# commit, and a change to any of them - a source, a test, the lockfile, a patch,
# the Rust core the bindings compile from, the workflow or one of its actions -
# gives a different one. Untracked files cannot reach a checkout, so the
# committed tree is the whole input. The runner's image goes in too, since the
# suites run on whatever Node and system libraries it ships.
#
# Usage: ci-inputs.sh [<commit>]   (default HEAD)
set -euo pipefail
rev="${1:-HEAD}"
{
    echo "v1 ${ImageOS:-unknown}"
    for path in dashboard crates vendor Cargo.toml Cargo.lock rust-toolchain.toml \
        .github/actions .github/scripts .github/workflows/dashboard-ci.yml; do
        echo "$path $(git rev-parse --verify --quiet "$rev:$path" || echo absent)"
    done
} | sha256sum | cut -c1-32
