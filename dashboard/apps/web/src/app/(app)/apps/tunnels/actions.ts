"use server";

/**
 * Tunnels server actions. Every one re-checks the permission and parses its input:
 * a tunnel starts containers on two servers and puts a hostname on an edge, so
 * nothing the form last saw is trusted.
 *
 * Only a `TunnelRefusal` reaches the screen in its own words; anything else - an
 * SSH failure, a daemon's answer - is logged here and replaced with a generic
 * sentence, because those messages name internals nobody asked to publish.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { normalizeHostname } from "@/lib/deploy/wireguard/tunnel-hostname";
import { getTranslations } from "@/lib/i18n/request";
import * as tunnels from "@/lib/deploy/wireguard/tunnel-service";
import * as shares from "@/lib/deploy/wireguard/share-service";
import { prisma } from "@polaris/db";
import { shareFailure } from "@/lib/deploy/wireguard/machine-ports";
import { chosen, serverShareSchema } from "@/lib/deploy/wireguard/share-input";

const TUNNELS_PATH = "/apps/tunnels";

const idSchema = z.object({ id: z.string().uuid() });
const idsSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(200) });
const pausedSchema = z.object({ id: z.string().uuid(), paused: z.boolean() });
const createSchema = z.object({
    publicServerId: z.string().uuid(),
    serviceId: z.string().uuid(),
    hostname: z.string().max(253).transform(normalizeHostname)
});

type Reply = { error?: string };

/** What went wrong, in the reader's words. */
async function failure(caught: unknown, where: string): Promise<string> {
    const t = await getTranslations("tunnels");
    if (caught instanceof tunnels.TunnelRefusal) return t(`refusals.${caught.code}`, caught.params);
    console.error(`[tunnels] ${where} failed`, caught);
    return t("refusals.generic");
}

export async function createTunnelAction(input: unknown): Promise<Reply & { id?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) {
        const hostnameIssue = parsed.error.issues.some((issue) => issue.path[0] === "hostname");
        return {
            error: (await getTranslations("tunnels"))(
                hostnameIssue ? "refusals.hostname" : "refusals.generic"
            )
        };
    }
    try {
        const created = await tunnels.createTunnel(user.id, parsed.data);
        await recordAudit({
            actorId: user.id,
            action: "deploy.tunnel.create",
            targetType: "wireguardTunnel",
            targetId: created.id,
            metadata: { hostname: parsed.data.hostname }
        });
        revalidatePath(TUNNELS_PATH);
        return { id: created.id };
    } catch (caught) {
        return { error: await failure(caught, "create") };
    }
}

export async function setTunnelPausedAction(input: unknown): Promise<Reply> {
    const user = await requirePermission("deploy.manage");
    const parsed = pausedSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("tunnels"))("refusals.notFound") };
    try {
        await tunnels.setTunnelPaused(user.id, parsed.data.id, parsed.data.paused);
        await recordAudit({
            actorId: user.id,
            action: parsed.data.paused ? "deploy.tunnel.pause" : "deploy.tunnel.resume",
            targetType: "wireguardTunnel",
            targetId: parsed.data.id
        });
    } catch (caught) {
        return { error: await failure(caught, "pause") };
    }
    revalidatePath(TUNNELS_PATH);
    return {};
}

export async function removeTunnelAction(input: unknown): Promise<Reply> {
    const user = await requirePermission("deploy.manage");
    const parsed = idSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("tunnels"))("refusals.notFound") };
    try {
        await tunnels.removeTunnel(user.id, parsed.data.id);
        await recordAudit({
            actorId: user.id,
            action: "deploy.tunnel.remove",
            targetType: "wireguardTunnel",
            targetId: parsed.data.id
        });
    } catch (caught) {
        return { error: await failure(caught, "remove") };
    }
    revalidatePath(TUNNELS_PATH);
    return {};
}

/** The live state of the tunnels on screen, each read from whichever end answers. */
export async function tunnelStatusesAction(
    input: unknown
): Promise<{ statuses?: Record<string, tunnels.TunnelStatus>; error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = idsSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("tunnels"))("refusals.notFound") };
    try {
        return { statuses: await tunnels.readTunnelStatuses(user.id, parsed.data.ids) };
    } catch (caught) {
        return { error: await failure(caught, "status") };
    }
}

// ---------------------------------------------------------------------------
// Port shares
// ---------------------------------------------------------------------------

/** Share a port of one of the owner's servers: both ends run as containers. */
export async function openServerShareAction(input: unknown): Promise<Reply & { id?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = serverShareSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("tunnels"))("shareRefusals.generic") };
    const data = parsed.data;
    try {
        const server = await prisma.deployTarget.findFirst({
            where: { id: data.originServerId, ownerId: user.id },
            select: { name: true }
        });
        if (!server) throw new shares.ShareRefusal("noServer");
        const opened = await shares.openShare(user.id, {
            ...chosen(data),
            keep: true,
            origin: "server",
            originLabel: server.name,
            originServerId: data.originServerId
        });
        await recordAudit({
            actorId: user.id,
            action: "deploy.share.open",
            targetType: "portShare",
            targetId: opened.id,
            metadata: { name: opened.name, protocol: opened.protocol, access: data.access, port: data.port }
        });
        revalidatePath(TUNNELS_PATH);
        return { id: opened.id };
    } catch (caught) {
        return { error: await shareFailure(caught, "open") };
    }
}

export async function stopShareAction(input: unknown): Promise<Reply> {
    const user = await requirePermission("deploy.manage");
    const parsed = idSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("tunnels"))("shareRefusals.notFound") };
    try {
        await shares.stopShare(user.id, parsed.data.id);
        await recordAudit({
            actorId: user.id,
            action: "deploy.share.stop",
            targetType: "portShare",
            targetId: parsed.data.id
        });
    } catch (caught) {
        return { error: await shareFailure(caught, "stop") };
    }
    revalidatePath(TUNNELS_PATH);
    return {};
}

/** The live state of the shares on screen, read from their public ends. */
export async function shareStatusesAction(
    input: unknown
): Promise<{ statuses?: Record<string, tunnels.TunnelStatus>; error?: string }> {
    const user = await requirePermission("deploy.manage");
    const parsed = idsSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("tunnels"))("shareRefusals.notFound") };
    try {
        return { statuses: await shares.readShareStatuses(user.id, parsed.data.ids) };
    } catch (caught) {
        return { error: await shareFailure(caught, "status") };
    }
}
