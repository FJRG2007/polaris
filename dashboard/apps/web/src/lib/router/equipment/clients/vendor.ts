/**
 * Who made a device, from the start of its MAC address. Pure.
 *
 * The table is the IEEE Registration Authority's public registry (MA-L, MA-M and
 * MA-S: 24, 28 and 36-bit blocks), bundled as `oui-data.json` by
 * `scripts/gen-oui.mjs`, so a lookup never leaves the machine. A device behind a
 * random ("private") address has no maker to find: the address says so itself, in
 * the second bit of its first byte, and is reported as private, never looked up.
 */

import data from "./oui-data.json";

/** Where the table comes from and when it was taken. */
export const OUI_SOURCE = { name: data.source, retrieved: data.retrieved } as const;

interface Tables {
    readonly large: Map<string, string>;
    readonly medium: Map<string, string>;
    readonly small: Map<string, string>;
}

let tables: Tables | null = null;

function build(rows: readonly (readonly [string, string])[]): Map<string, string> {
    const built = new Map<string, string>();
    for (const [name, prefixes] of rows)
        for (const prefix of prefixes.split(" ")) built.set(prefix, name);
    return built;
}

function held(): Tables {
    tables ??= {
        large: build(data.l as [string, string][]),
        medium: build(data.m as [string, string][]),
        small: build(data.s as [string, string][])
    };
    return tables;
}

/** The hex digits of a MAC, uppercase, or null when it is not twelve of them. */
function hexOf(mac: string): string | null {
    const hex = mac.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    return hex.length === 12 ? hex : null;
}

/** A locally administered address: made up by the device, not assigned to a maker. */
export function isPrivateMac(mac: string): boolean {
    const hex = hexOf(mac);
    return hex !== null && (Number.parseInt(hex.slice(0, 2), 16) & 0b10) !== 0;
}

/** The maker's short name, or null when the address is private or not in the registry. */
export function vendorOf(mac: string): string | null {
    const hex = hexOf(mac);
    if (hex === null || isPrivateMac(mac)) return null;
    const { large, medium, small } = held();
    // The finest block wins: a 24-bit block the IEEE shares out is listed finer.
    return (
        small.get(hex.slice(0, 9)) ??
        medium.get(hex.slice(0, 7)) ??
        large.get(hex.slice(0, 6)) ??
        null
    );
}
