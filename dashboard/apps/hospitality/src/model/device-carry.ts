/**
 * Moving a linked device between two addresses of this same Polaris: the
 * carry secret rides in the URL fragment of the new address, which the
 * browser never sends to any server. Pure.
 */

/** How long a carry may wait to be redeemed: a page load, with room to spare. */
export const CARRY_TTL_MS = 2 * 60_000;

const FRAGMENT = "#carry=";

/** The address to open on the other origin, carrying the secret. */
export function carryHref(origin: string, carry: string): string {
    return `${origin}/hospitality-link${FRAGMENT}${encodeURIComponent(carry)}`;
}

/** The carry secret in a location hash, or null. */
export function readCarry(hash: string): string | null {
    if (!hash.startsWith(FRAGMENT)) return null;
    const carry = decodeURIComponent(hash.slice(FRAGMENT.length));
    return /^[A-Za-z0-9_-]{20,100}$/.test(carry) ? carry : null;
}
