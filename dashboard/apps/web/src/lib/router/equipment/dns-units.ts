/**
 * What the router's DNS screen says in a person's terms: how long an answer is
 * kept as "1 week" rather than 604800, the resolvers worth offering by name, and
 * whether one typed upstream address is usable. Pure; the schema in `ros-dns.ts`
 * stays the authority on what is stored.
 */

import { DNS_UPSTREAM_PRESETS } from "@/lib/dns-blocker/settings";
import { isIpv4, isIpv6, MAX_TTL } from "./ros-dns";

export type TtlUnit = "w" | "d" | "h" | "m" | "s";

/** The lengths offered by name; any other is typed in exactly. */
export const TTL_PRESETS = [300, 3600, 21_600, 86_400, MAX_TTL] as const;

const UNITS: readonly (readonly [TtlUnit, number])[] = [
    ["w", 604_800],
    ["d", 86_400],
    ["h", 3600],
    ["m", 60]
];

/** `86400` as one day: the largest unit that holds it exactly, seconds when none does. */
export function ttlParts(seconds: number): { unit: TtlUnit; count: number } {
    for (const [unit, size] of UNITS)
        if (seconds >= size && seconds % size === 0) return { unit, count: seconds / size };
    return { unit: "s", count: seconds };
}

/** The public resolvers the Network filter offers, as the plain addresses a router asks. */
export const RESOLVER_PRESETS = DNS_UPSTREAM_PRESETS.flatMap((preset) =>
    (preset.id === "cloudflare" || preset.id === "quad9" || preset.id === "google") &&
    preset.bootstrap.length > 0
        ? [{ id: preset.id, servers: [...preset.bootstrap] }]
        : []
);

export type ResolverIssue = "badAddress" | "duplicate";

/** The address as the router keeps it: trimmed and lowercase. */
export const normalizeResolver = (value: string) => value.trim().toLowerCase();

/**
 * Why a typed upstream address cannot be used, or null. A box not typed in yet is
 * incomplete, not wrong, so it has no issue.
 */
export function resolverIssue(value: string, others: readonly string[]): ResolverIssue | null {
    const address = normalizeResolver(value);
    if (address === "") return null;
    if (!isIpv4(address) && !isIpv6(address)) return "badAddress";
    return others.some((one) => normalizeResolver(one) === address) ? "duplicate" : null;
}
