/**
 * Ports of the machines an app runs on one of the owner's servers, on addresses of
 * their own: port sharing, asked for by that app. The app says which machine and at
 * which address it answers; who may share a port, what is typed and what is kept are
 * decided here, as for a port of the server itself.
 *
 * Server-only.
 */

import { isIP } from "node:net";
import { prisma } from "@polaris/db";
import * as shares from "./share-service";
import { isPrivateIp } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import type { TunnelStatus } from "./tunnel-service";
import { getTranslations } from "@/lib/i18n/request";
import { chosen, machineShareSchema } from "./share-input";
import { requireUser, sessionCan } from "@/lib/session";
import { getOrCreateHostTarget } from "@/lib/deploy-target-service";

/** Where a machine answers: one of the owner's servers, and its address there. */
export interface MachineAt {
    readonly hostId: string;
    readonly address: string;
}

export interface MachinePorts {
    readonly shares: shares.ShareView[];
    readonly statuses: Record<string, TunnelStatus>;
    readonly orgs: { id: string; name: string }[];
}

export type PortAnswer = { readonly id: string } | { readonly error: string };

/** The refusal in the reader's words; anything else is logged, never shown. */
export async function shareFailure(caught: unknown, where: string): Promise<string> {
    const t = await getTranslations("tunnels");
    if (caught instanceof shares.ShareRefusal) return t(`shareRefusals.${caught.code}`, caught.params);
    console.error(`[shares] ${where} failed`, caught);
    return t("shareRefusals.generic");
}

async function serverOf(ownerId: string, hostId: string) {
    const host = await prisma.host.findFirst({
        where: { id: hostId, ownerId },
        select: { id: true, name: true, address: true }
    });
    if (!host) throw new shares.ShareRefusal("noServer");
    return { host, target: await getOrCreateHostTarget(host.id, ownerId, host.name) };
}

/** Whether whoever is signed in may put a port on a public address. */
export async function mayShare(): Promise<boolean> {
    return sessionCan(await requireUser(), "deploy.manage");
}

/** These shares of the reader's, how each is doing, and who else they could be for. */
export async function portsOf(ids: readonly string[]): Promise<MachinePorts> {
    const user = await requireUser();
    if (!(await sessionCan(user, "deploy.manage"))) return { shares: [], statuses: {}, orgs: [] };
    const [list, statuses, memberships] = await Promise.all([
        ids.length > 0 ? shares.listShares(user.id, ids) : [],
        ids.length > 0 ? shares.readShareStatuses(user.id, ids) : {},
        prisma.organizationMember.findMany({
            where: { userId: user.id },
            select: { org: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" },
            take: 100
        })
    ]);
    return { shares: list, statuses, orgs: memberships.map((row) => row.org) };
}

/** Put a machine's port on an address. `label` is what the lists call the machine. */
export async function openPort(at: MachineAt, label: string, input: unknown): Promise<PortAnswer> {
    const user = await requireUser();
    const parsed = machineShareSchema.safeParse(input);
    if (!parsed.success || !(await sessionCan(user, "deploy.manage")))
        return { error: (await getTranslations("tunnels"))("shareRefusals.generic") };
    try {
        const { host, target } = await serverOf(user.id, at.hostId);
        // Straight to the machine's own server when the internet reaches it. A web address
        // is always on this Polaris's domain, whose certificate it has.
        const direct = parsed.data.protocol !== "http" && !(isIP(host.address) && isPrivateIp(host.address));
        const opened = await shares.openShare(user.id, {
            ...chosen(parsed.data),
            keep: true,
            origin: "server",
            originLabel: label.slice(0, 120),
            originServerId: target.id,
            originHost: at.address,
            ...(direct ? { serverId: target.id } : {})
        });
        await recordAudit({
            actorId: user.id,
            action: "deploy.share.open",
            targetType: "portShare",
            targetId: opened.id,
            metadata: {
                name: opened.name,
                protocol: opened.protocol,
                access: parsed.data.access,
                port: parsed.data.port,
                machine: label.slice(0, 120)
            }
        });
        return { id: opened.id };
    } catch (caught) {
        return { error: await shareFailure(caught, "open") };
    }
}

/**
 * Take a machine's port off its address. `actorId` is null when Polaris does it by
 * itself, as when the machine is gone. Null once nothing is left of it.
 */
export async function closePort(
    ownerId: string,
    id: string,
    actorId: string | null
): Promise<string | null> {
    try {
        await shares.stopShare(ownerId, id);
        await recordAudit({
            actorId,
            action: "deploy.share.stop",
            targetType: "portShare",
            targetId: id
        });
        return null;
    } catch (caught) {
        // Stopped from the list of shares, or it expired.
        if (caught instanceof shares.ShareRefusal && caught.code === "notFound") return null;
        return shareFailure(caught, "stop");
    }
}

/** Which of these are still open. */
export async function openPorts(ids: readonly string[]): Promise<string[]> {
    const rows = await prisma.portShare.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

/** The machine answers somewhere else now; what is open to it goes on leading to it. */
export async function followPort(ownerId: string, id: string, at: MachineAt): Promise<void> {
    const { target } = await serverOf(ownerId, at.hostId);
    await shares.moveShareOrigin(ownerId, id, { serverId: target.id, host: at.address });
}
