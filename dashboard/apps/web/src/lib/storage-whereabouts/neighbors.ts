/**
 * The host's neighbor table: which hardware address answered for which IP.
 *
 * Neither the web container nor the host daemon can read it. Both sit on Docker
 * bridges, so their own tables list the bridge gateway and nothing on the LAN.
 * The one part of Polaris on the host's network is the mDNS responder - it has to
 * be, multicast does not cross a bridge - and `/proc/net/arp` read from inside it
 * is the host's table. So the daemon is asked to run one read-only `awk` there,
 * through the same exec it runs a database statement with.
 *
 * Returns nothing rather than failing where that is not possible (the limited
 * edition has no daemon; an install without the responder has no host-network
 * container): a storage's identity is then its SMB answer alone.
 *
 * Server-only.
 */

import { normalizeMac } from "./identity";
import { HostdClient } from "@polaris/hostd-client";

/** The responder, by its compose labels: its name changes on every recreate. */
const RESPONDER_FILTER = encodeURIComponent(
    JSON.stringify({
        label: ["com.docker.compose.project=polaris", "com.docker.compose.service=mdns"],
        status: ["running"]
    })
);

/**
 * Complete entries of `/proc/net/arp`, as address, flags and hardware address
 * per line, one page at a time, then a `# <total>` line.
 *
 * Reduced in the container rather than here because the daemon cuts what an exec
 * says at 16 KB. Every sweep of a /24 leaves an incomplete entry per silent
 * address, so a host with a few networks holds hundreds of them: read whole, the
 * table was cut long before the device being asked about, and a NAS that had not
 * moved could not be confirmed. Incomplete entries are dropped in the container,
 * and what is left is read in pages that each fit under the cut.
 */
const READ_PAGE = [
    "awk",
    '$4 != "00:00:00:00:00:00" && NR > 1 { n++; if (n > from && n <= to) print $1, $3, $4 } END { print "#", n + 0 }',
    "/proc/net/arp"
] as const;

/** Lines per page: the longest line is 38 bytes, so a page stays under 16 KB. */
export const NEIGHBOR_PAGE = 400;

/** The awk command for one page of complete entries, after `from` of them. */
export function neighborPageCommand(from: number): string[] {
    const [awk, program, file] = READ_PAGE;
    return [awk, "-v", `from=${from}`, "-v", `to=${from + NEIGHBOR_PAGE}`, program, file];
}

/** The total a page reports, or null when the page did not finish. */
export function neighborPageTotal(output: string): number | null {
    const match = /^# (\d+)\s*$/m.exec(output);
    return match ? Number(match[1]) : null;
}

/** IP address -> hardware address, complete entries only. */
export type NeighborTable = ReadonlyMap<string, string>;

/**
 * The lines `READ_TABLE` prints, as a table. An entry whose flags lack
 * ATF_COM (0x2) is one the kernel is still asking about or has given up on -
 * "INCOMPLETE" in `ip neigh` - and its all-zero address means nothing.
 */
export function parseNeighborTable(output: string): Map<string, string> {
    const table = new Map<string, string>();
    for (const line of output.split(/\r?\n/)) {
        const [address, flags, hardware] = line.trim().split(/\s+/);
        if (!address || !flags || !hardware) continue;
        if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) continue;
        const value = Number.parseInt(flags, 16);
        if (!Number.isFinite(value) || (value & 0x2) === 0) continue;
        const mac = normalizeMac(hardware);
        if (mac) table.set(address, mac);
    }
    return table;
}

/** When the last "could not read" line was logged. In this process only. */
let lastComplaint = 0;

/** Log why the table is empty, at most once a minute: an empty table is what
 *  makes a known NAS unverifiable, and without the reason nobody can tell
 *  which part is missing. */
function complain(reason: string): Map<string, string> {
    if (Date.now() - lastComplaint > 60_000) {
        lastComplaint = Date.now();
        console.error(`storage: the host's neighbor table could not be read - ${reason}`);
    }
    return new Map();
}

/** The responder's container id - Polaris's one process on the host's network -
 *  or a sentence saying why there is none. */
export async function responderContainer(
    client: HostdClient
): Promise<{ id: string } | { reason: string }> {
    const listing = await client.dockerRequest(
        "GET",
        `/containers/json?filters=${RESPONDER_FILTER}`
    );
    if (listing.status !== 200) return { reason: `listing answered ${listing.status}` };
    const parsed = JSON.parse(listing.body) as unknown;
    const first = Array.isArray(parsed) ? (parsed[0] as { Id?: unknown } | undefined) : undefined;
    return typeof first?.Id === "string"
        ? { id: first.Id }
        : { reason: "the mDNS responder is not running" };
}

/** Read the host's neighbor table, or an empty one when it cannot be read. */
export async function readNeighborTable(client = new HostdClient()): Promise<NeighborTable> {
    try {
        const responder = await responderContainer(client);
        if ("reason" in responder) return complain(responder.reason);
        const table = new Map<string, string>();
        for (let from = 0; ; from += NEIGHBOR_PAGE) {
            const run = await client.execRun(responder.id, neighborPageCommand(from));
            if (run.code !== 0) return complain(`the read exited ${run.code}`);
            const total = neighborPageTotal(run.output);
            if (total === null) return complain("a page of the table came back cut");
            for (const [address, mac] of parseNeighborTable(run.output)) table.set(address, mac);
            if (from + NEIGHBOR_PAGE >= total) return table;
        }
    } catch (error) {
        return complain(error instanceof Error ? error.message : String(error));
    }
}
