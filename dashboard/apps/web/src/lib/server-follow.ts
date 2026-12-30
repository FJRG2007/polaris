/**
 * Following a server that moved.
 *
 * A machine found at another address by presenting the host key this server is
 * pinned to is the same machine (`server-local-path`), so Polaris starts using
 * that address by itself, writes it down and tells whoever owns the server.
 *
 * The scheduled pass does this without anybody opening a screen, for servers
 * already registered too: it asks each one recorded at a private address whether
 * it answers, keeps the "not reachable since" clock, and looks for the ones that
 * have stayed silent. A server recorded by name is left alone: the name is meant
 * to follow the machine, and replacing it with an address would lose that.
 */

import { prisma } from "@polaris/db";
import { notify } from "@/lib/notifications/dispatch";
import { recordAudit } from "@/lib/audit-service";
import { recordServerEvent } from "@/lib/server-notes-service";
import { noteProbe, probeTcp } from "@/lib/server-status";
import { wordsFor } from "@/lib/notifications/notice-words";
import { adoptLocalPath, findLocalPath } from "@/lib/server-local-path";

/** How long a server stays silent before it is looked for: longer than a reboot. */
const SILENT_MS = 4 * 60_000;
/** How long between two looks for one that was not found. */
const LOOK_AGAIN_MS = 30 * 60_000;
/** Probes in the air at once. */
const WIDTH = 16;

/** When each server was last looked for. In this process only: a second one
 *  looking again costs a sweep, and the address is written after its key check. */
const looked = new Map<string, number>();

/** An IPv4 address a router lends and may lend to somebody else. */
export function isLeasedAddress(address: string): boolean {
    return /^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3}){2,3}$/.test(address);
}

/**
 * Start using the address a server was found at, and say so. The host key is
 * checked again inside `adoptLocalPath`.
 */
export async function followMove(
    server: { id: string; ownerId: string; name: string; address: string },
    address: string
): Promise<{ error?: string }> {
    const result = await adoptLocalPath(server.id, server.ownerId, address);
    if (result.error) return result;
    looked.delete(server.id);
    const move = { from: server.address, to: address };
    await recordAudit({
        actorId: server.ownerId,
        action: "server.address.recovered",
        targetType: "host",
        targetId: server.id,
        metadata: move
    });
    await recordServerEvent(server.id, server.ownerId, "address", { to: address }).catch(() => undefined);
    try {
        const t = await wordsFor(server.ownerId, "notices");
        const words = { name: server.name, ...move };
        await notify({
            userId: server.ownerId,
            event: "server.moved",
            title: t("server.movedTitle", words),
            body: t("server.movedBody", words),
            level: "info",
            href: `/apps/servers/${server.id}`,
            metadata: { hostId: server.id, ...move }
        });
    } catch (error) {
        console.error("polaris: could not tell the owner a server moved:", error);
    }
    return {};
}

/** One scheduled pass over every registered server recorded at a leased address. */
export async function followMovedServers(): Promise<void> {
    const hosts = (
        await prisma.host.findMany({
            where: { status: "active" },
            select: { id: true, ownerId: true, name: true, address: true, port: true, offlineSince: true }
        })
    ).filter((host) => isLeasedAddress(host.address));

    const silent: typeof hosts = [];
    for (let start = 0; start < hosts.length; start += WIDTH) {
        await Promise.all(
            hosts.slice(start, start + WIDTH).map(async (host) => {
                const up = (await probeTcp(host.address, host.port)).detail === null;
                await noteProbe(host, up);
                if (up) looked.delete(host.id);
                else if (host.offlineSince && Date.now() - host.offlineSince.getTime() >= SILENT_MS) silent.push(host);
            })
        );
    }

    // One sweep at a time: each asks a whole network.
    for (const host of silent) {
        if (Date.now() - (looked.get(host.id) ?? 0) < LOOK_AGAIN_MS) continue;
        looked.set(host.id, Date.now());
        try {
            const path = await findLocalPath(host.id, host.ownerId);
            if (path.kind === "found" && path.moved) await followMove(host, path.address);
        } catch (error) {
            console.error(`polaris: could not look for the server ${host.id}:`, error);
        }
    }
}
