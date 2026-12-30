/**
 * Asking another enrolled server whether an address answers it, the way a visitor
 * elsewhere would find it. Only ever a public address: a private one is something
 * else on that server's own network.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { isPrivateIp } from "@polaris/core";
import { execCommand } from "@polaris/ssh";
import { borrowSsh } from "@/lib/connection-pool";
import { getHostConnection } from "@/lib/host-service";
import * as check from "@/lib/backup-access/outside-check";

const READY_MS = 8_000;
/** What a server may take past the check's own limit before it is given up on. */
const SLACK_MS = 10_000;

/** Run one check on a server and hand back what it printed. */
async function runOn(host: { id: string; ownerId: string }, script: string): Promise<string> {
    const connection = await getHostConnection(host.id, host.ownerId);
    const lease = await borrowSsh("exec", host.id, {
        host: connection.address,
        port: connection.port,
        username: connection.username,
        auth: connection.auth,
        // Pinned like every other probe: an empty list refuses rather than trusts.
        pinnedHostKey: connection.hostKey ?? [],
        readyTimeoutMs: READY_MS
    });
    let output = "";
    try {
        await execCommand(lease.client, "sh -s", {
            input: script,
            onStdout: (chunk) => {
                output += chunk.toString("utf8");
            }
        });
    } finally {
        lease.release();
    }
    return output;
}

/**
 * The server that checks from outside: `preferred` when it is one, else the first
 * active machine enrolled as a VPS or cloud server. A machine that has one of the
 * addresses being checked is not outside.
 */
export async function outsideMachine(
    addresses: readonly string[],
    preferred: string | null = null
): Promise<{ id: string; name: string; ownerId: string } | null> {
    const hosts = await prisma.host.findMany({
        where: {
            status: "active",
            owner: { isAdmin: true },
            OR: [
                { environment: { in: ["vps", "cloud"] } },
                ...(preferred ? [{ id: preferred }] : [])
            ]
        },
        select: { id: true, name: true, ownerId: true, address: true },
        orderBy: { createdAt: "asc" },
        take: 20
    });
    const outside = hosts.filter((host) => !addresses.includes(host.address));
    return outside.find((host) => host.id === preferred) ?? outside[0] ?? null;
}

/** Whether a port of an address opens from a server. Null when it did not say. */
export async function portFrom(
    host: { id: string; ownerId: string },
    address: string,
    port = 443
): Promise<check.OutsideAnswer | null> {
    if (isPrivateIp(address)) return null;
    return check.readOutside(await runOn(host, check.outsideScript(address, port)));
}

/** What a web address answers a server with, dialed at `address`. */
export async function webFrom(
    host: { id: string; ownerId: string },
    address: string,
    url: string,
    timeoutMs: number
): Promise<check.OutsideWebAnswer | null> {
    if (isPrivateIp(address)) return null;
    return check.readOutsideWeb(
        await runOn(host, check.outsideWebScript(address, url, timeoutMs))
    );
}

/** What one server answered, for an app that asked several. */
export interface ServerAnswer {
    readonly id: string;
    readonly name: string;
    /** Null when the server could not be asked, or could not tell. */
    readonly answer: check.OutsideWebAnswer | null;
}

/**
 * Ask several servers about one address, all at once and each on its own time
 * limit. A server that is gone is left out. For the apps, which name servers a
 * person who may use them chose.
 */
export async function askServers(
    ids: readonly string[],
    target: { readonly address: string; readonly timeoutMs: number } & (
        | { readonly url: string }
        | { readonly port: number }
    )
): Promise<ServerAnswer[]> {
    const hosts = await prisma.host.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, name: true, ownerId: true },
        orderBy: [{ name: "asc" }, { id: "asc" }]
    });
    return Promise.all(
        hosts.map(async (host) => {
            const asked =
                "url" in target
                    ? webFrom(host, target.address, target.url, target.timeoutMs)
                    : portFrom(host, target.address, target.port).then(
                          (opened) => opened && { ...opened, status: null }
                      );
            let timer: NodeJS.Timeout | undefined;
            const late = new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), target.timeoutMs + SLACK_MS);
            });
            const answer = await Promise.race([asked.catch(() => null), late]);
            clearTimeout(timer);
            return { id: host.id, name: host.name, answer };
        })
    );
}
