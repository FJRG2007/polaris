/**
 * A long list of addresses and ranges, asked "is this one in it?" once per request.
 *
 * `ipAllowed` walks its list and parses every entry again, which is right for the
 * handful a rule holds and wrong for a saved list of thousands. This parses once, folds
 * overlapping ranges together, and answers with a binary search.
 */

import ipaddr from "ipaddr.js";

export interface IpSet {
    readonly size: number;
    has(address: string): boolean;
}

type Range = [bigint, bigint];

function toNumber(address: ipaddr.IPv4 | ipaddr.IPv6): bigint {
    return address.toByteArray().reduce((total, byte) => (total << 8n) | BigInt(byte), 0n);
}

/** An IPv4 address carried in IPv6 form is that IPv4 address, as everywhere else. */
function fold(address: ipaddr.IPv4 | ipaddr.IPv6): ipaddr.IPv4 | ipaddr.IPv6 {
    if (address.kind() !== "ipv6") return address;
    const six = address as ipaddr.IPv6;
    return six.isIPv4MappedAddress() ? six.toIPv4Address() : six;
}

function rangeOf(entry: string): { readonly four: boolean; readonly range: Range } | null {
    const text = entry.trim();
    try {
        if (!text.includes("/")) {
            const address = fold(ipaddr.parse(text));
            const at = toNumber(address);
            return { four: address.kind() === "ipv4", range: [at, at] };
        }
        const [base, bits] = ipaddr.parseCIDR(text);
        const four = base.kind() === "ipv4";
        const host = BigInt((four ? 32 : 128) - bits);
        const from = (toNumber(base) >> host) << host;
        return { four, range: [from, from + (1n << host) - 1n] };
    } catch {
        return null;
    }
}

function merged(ranges: Range[]): Range[] {
    ranges.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const out: Range[] = [];
    for (const [from, to] of ranges) {
        const last = out[out.length - 1];
        if (last && from <= last[1] + 1n) {
            if (to > last[1]) last[1] = to;
        } else out.push([from, to]);
    }
    return out;
}

function covers(ranges: readonly Range[], at: bigint): boolean {
    let low = 0;
    let high = ranges.length - 1;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const [from, to] = ranges[middle]!;
        if (at < from) high = middle - 1;
        else if (at > to) low = middle + 1;
        else return true;
    }
    return false;
}

/** Entries that are not an address or a range are left out: a malformed one never
 *  widens the set. */
export function compileIpSet(entries: readonly string[]): IpSet {
    const four: Range[] = [];
    const six: Range[] = [];
    let size = 0;
    for (const entry of entries) {
        const parsed = rangeOf(entry);
        if (!parsed) continue;
        size += 1;
        (parsed.four ? four : six).push(parsed.range);
    }
    const byFour = merged(four);
    const bySix = merged(six);
    return {
        size,
        has(address) {
            try {
                const parsed = fold(ipaddr.parse(address.trim()));
                return covers(parsed.kind() === "ipv4" ? byFour : bySix, toNumber(parsed));
            } catch {
                return false;
            }
        }
    };
}
