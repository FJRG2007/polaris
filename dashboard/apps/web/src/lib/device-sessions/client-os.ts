/**
 * The OS a device sign-in's user-agent names. The CLI sends
 * `polaris-cli/<version> (<platform>; <arch>; node <version>)` - the Stream Deck
 * plugin says the same as `polaris-streamdeck/`, the Companion module as
 * `polaris-companion/` - with Node's platform names (`win32`, `darwin`). Polaris
 * Terminal sends `polaris-terminal/<version> (<os>; <arch>)` with Rust's
 * (`windows`, `macos`). No browser parser recognizes either, so they are read
 * here; anything else goes to the shared parser.
 */

import { describeClient } from "@polaris/core";

const PLATFORMS: Readonly<Record<string, string>> = {
    win32: "Windows",
    windows: "Windows",
    darwin: "macOS",
    macos: "macOS",
    linux: "Linux",
    freebsd: "BSD",
    openbsd: "BSD",
    netbsd: "BSD"
};

export function cliOs(userAgent: string | null): string {
    const platform = /^polaris-(?:cli|streamdeck|companion|terminal)\/\S+ \(([a-z0-9]+)[;)]/.exec(
        userAgent ?? ""
    )?.[1];
    return (platform && PLATFORMS[platform]) || describeClient(userAgent).os;
}
