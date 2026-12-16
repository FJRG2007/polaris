/**
 * Who made a device, from the first three bytes of its MAC address. Pure.
 *
 * A phone or laptop that hides behind a random ("private") address has no
 * maker to find: the address says so itself, in the second bit of its first
 * byte, and is reported as private rather than looked up.
 */

import { OUI_VENDORS } from "./oui-table";

let table: Map<string, string> | null = null;

function vendors(): Map<string, string> {
    if (table) return table;
    const built = new Map<string, string>();
    for (const [name, prefixes] of OUI_VENDORS)
        for (const prefix of prefixes.split(" ")) built.set(prefix, name);
    table = built;
    return built;
}

/** The six hex digits a MAC starts with, uppercase, or null when it is not a MAC. */
function prefixOf(mac: string): string | null {
    const hex = mac.replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    return hex.length === 12 ? hex.slice(0, 6) : null;
}

/** A locally administered address: made up by the device, not assigned to a maker. */
export function isPrivateMac(mac: string): boolean {
    const prefix = prefixOf(mac);
    return prefix !== null && (Number.parseInt(prefix.slice(0, 2), 16) & 0b10) !== 0;
}

/** The maker's short name, or null when the prefix is private or not in the table. */
export function vendorOf(mac: string): string | null {
    const prefix = prefixOf(mac);
    if (prefix === null || isPrivateMac(mac)) return null;
    return vendors().get(prefix) ?? null;
}
