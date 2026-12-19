/**
 * The pure decisions behind following a LAN device by its hardware (MAC)
 * address instead of the IP it was added with: which spelling is the same MAC,
 * which of the places a MAC was seen is where the device is now, and how often a
 * device that went quiet is looked for.
 *
 * No network and no database here, so every rule can be asserted in a test.
 */

import { macHex } from "@polaris/core";

/** A device that stopped answering is looked for at most this often. */
export const REDISCOVER_EVERY_MS = 3 * 60 * 1000;

/** How long a camera's "found at a new address" notice stays on it. */
export const MOVED_NOTICE_MS = 7 * 24 * 60 * 60 * 1000;

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** A MAC as `AA:BB:CC:DD:EE:FF`, whatever separators or case it arrived in, or
 *  null for anything that is not one. */
export function canonicalMac(value: string | null | undefined): string | null {
    const hex = macHex(value);
    return hex ? (hex.toUpperCase().match(/../g) as string[]).join(":") : null;
}

/** Whether two spellings are the same hardware address. */
export function sameMac(left: string | null | undefined, right: string | null | undefined) {
    const one = macHex(left);
    return one !== null && one === macHex(right);
}

/** One place a MAC was seen, and whether the device answers there. */
export interface SeenAt {
    readonly address: string;
    readonly mac: string;
    /** Its service port accepted a connection. */
    readonly answers: boolean;
}

/**
 * The address a device with this MAC has moved to, or null to leave it alone.
 *
 * Only an IPv4 address that is not the stored one, carries this MAC and answers
 * counts: an address that merely appears in a table says the MAC was there, not
 * that the device can be reached. The first such in the order given wins, so a
 * caller lists the freshest source first.
 */
export function pickNewAddress(
    stored: string,
    mac: string | null | undefined,
    seen: readonly SeenAt[]
): string | null {
    if (!macHex(mac)) return null;
    const current = stored.trim();
    for (const one of seen) {
        const address = one.address.trim();
        if (address === current || !IPV4.test(address)) continue;
        if (!one.answers || !sameMac(one.mac, mac)) continue;
        return address;
    }
    return null;
}

/** Whether a device last looked for at `last` may be looked for again now. */
export function mayRediscover(
    last: number | undefined,
    now: number,
    every = REDISCOVER_EVERY_MS
): boolean {
    return last === undefined || now - last >= every;
}

/** Whether a "moved" notice is still worth showing. */
export function movedNoticeFresh(at: string | null, now: number): boolean {
    if (!at) return false;
    const when = Date.parse(at);
    return Number.isFinite(when) && now - when >= 0 && now - when < MOVED_NOTICE_MS;
}
