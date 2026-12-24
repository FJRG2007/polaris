/**
 * The TVs the server knows of, and how they join the desktop app's own search.
 * The computer only searches its own network; the server also knows the TVs of
 * Places and sweeps every network it holds a leg on. Shared by the route and the
 * install dialog, so it stays free of server imports.
 */

import { z } from "zod";

export const NETWORK_TVS_PATH = "/api/account/tv/network";

const networkSchema = z.object({ cidr: z.string(), name: z.string().nullable() });

const tvSchema = z.object({
    host: z.string(),
    /** The Android TV remote port when the server saw it answer; null for a TV only Places knows. */
    port: z.number().int().nullable(),
    name: z.string(),
    network: z.string()
});

export const networkTvsSchema = z.object({
    tvs: z.array(tvSchema),
    /** The named networks, for an address typed rather than picked. Empty for someone who does not manage Places. */
    networks: z.array(networkSchema)
});

export type NetworkTvs = z.infer<typeof networkTvsSchema>;
export type NetworkTv = z.infer<typeof tvSchema>;
type Network = z.infer<typeof networkSchema>;

export const NO_NETWORK_TVS: NetworkTvs = { tvs: [], networks: [] };

function toNumber(ip: string): number {
    return ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
}

function inside(host: string, cidr: string): boolean {
    const [base, bits] = cidr.split("/");
    const size = 2 ** (32 - Number(bits));
    return Boolean(base) && Math.floor(toNumber(host) / size) === Math.floor(toNumber(base!) / size);
}

/** What to call the network an address is on: its name, its range, or the /24 around it. */
export function networkLabel(host: string, networks: readonly Network[]): string {
    const found = networks.find((network) => inside(host, network.cidr));
    return found ? (found.name ?? found.cidr) : `${host.split(".").slice(0, 3).join(".")}.0/24`;
}

/**
 * One list from what this computer found and what the server knows, one entry per
 * address. A name the TV announced to this computer wins over the server's.
 */
export function mergeTvs(
    found: readonly string[],
    named: Readonly<Record<string, string>>,
    server: NetworkTvs
): { host: string; name: string | null; network: string }[] {
    const known = new Map(server.tvs.map((tv) => [tv.host, tv]));
    const hosts = [...new Set([...found, ...known.keys()])].sort((a, b) => toNumber(a) - toNumber(b));
    return hosts.map((host) => ({
        host,
        name: named[host] || known.get(host)?.name || null,
        network: known.get(host)?.network ?? networkLabel(host, server.networks)
    }));
}

/** The server's list. Empty for a server without the route, or one that cannot answer. */
export async function fetchNetworkTvs(): Promise<NetworkTvs> {
    try {
        const response = await fetch(NETWORK_TVS_PATH, { cache: "no-store" });
        if (!response.ok) return NO_NETWORK_TVS;
        const parsed = networkTvsSchema.safeParse(await response.json());
        return parsed.success ? parsed.data : NO_NETWORK_TVS;
    } catch {
        return NO_NETWORK_TVS;
    }
}
