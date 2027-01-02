#!/usr/bin/env bash
# Builds the macOS helper of Polar's use of the computer and stages it for the
# packager in computer-helper/stage/computer-helper. Run from `clients/desktop/`
# with ARCH set to arm64 or x64, or empty for this machine's own. The app's
# signature covers it (forge signs every binary it packs). A package made
# without it still runs: only this feature says it is not available.

set -euo pipefail

case "${ARCH:-$(uname -m)}" in
    arm64) arch=arm64 ;;
    *) arch=x86_64 ;;
esac
stage=computer-helper/stage/computer-helper
rm -rf "$stage"
mkdir -p "$stage"
xcrun swiftc -O -target "$arch-apple-macos12.0" -o "$stage/polaris-computer" computer-helper/main.swift
