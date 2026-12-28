/**
 * The addresses a Polaris TV says it has on its own network, from `?lan=` on
 * its `/api/tv/state` poll. The address the TV calls from is the router's when
 * it reaches this instance through its public name, so this is how Places
 * still finds which of its televisions runs which Polaris TV.
 *
 * Kept in this process, like shows: a restart forgets them until the TV's next
 * poll, a minute later. One entry per TV key, so the map stays small.
 *
 * Server-only.
 */

import { plainAddress } from "./filter-reach";
import { isIpv4, isPrivateIp } from "@polaris/core";

const MAX_ADDRESSES = 4;
/** A TV that stopped polling is forgotten after this long. */
const KEPT_MS = 24 * 60 * 60_000;
/** Far more TVs than one instance has; past it the oldest go first. */
const MAX_TVS = 5_000;

const reported = new Map<string, { addresses: readonly string[]; at: number }>();

/** A private IPv4 on a TV's network: never loopback, link-local or unspecified. */
function isLanAddress(value: string): boolean {
    if (!isIpv4(value) || !isPrivateIp(value)) return false;
    return !/^(127|0|169\.254)\./.test(value) && !/^(22[4-9]|2[3-5]\d)\./.test(value);
}

/** The addresses in a `lan` query value; a malformed one is dropped, never refused. */
export function readLanAddresses(raw: string | null): string[] {
    if (!raw) return [];
    const found = raw
        .slice(0, 200)
        .split(",")
        .map((one) => plainAddress(one))
        .filter(isLanAddress);
    return [...new Set(found)].slice(0, MAX_ADDRESSES);
}

export function noteLanAddresses(keyId: string, addresses: readonly string[], now = Date.now()): void {
    if (addresses.length === 0) return;
    reported.delete(keyId);
    reported.set(keyId, { addresses, at: now });
    if (reported.size > MAX_TVS) {
        const oldest = reported.keys().next().value;
        if (oldest !== undefined) reported.delete(oldest);
    }
}

/** What this TV last said it has, or none when it never said or said it long ago. */
export function lanAddressesOf(keyId: string, now = Date.now()): readonly string[] {
    const entry = reported.get(keyId);
    if (!entry) return [];
    if (now - entry.at > KEPT_MS) {
        reported.delete(keyId);
        return [];
    }
    return entry.addresses;
}

/** Test seam. */
export function forgetLanAddresses(): void {
    reported.clear();
}
