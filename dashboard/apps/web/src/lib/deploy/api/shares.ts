/**
 * The port sharing half of the public API (`polaris share`): what the routes under
 * `/api/v1/tunnels/shares` call. Every route needs the `deploy.manage` scope - a
 * share starts a container on a server and puts an address on the internet - and a
 * key confined to one project cannot open one at all.
 */

import { z } from "zod";
import { DeployApiRefusal } from "./refusal";
import { shareCreateSchema } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import { requireScope, type DeployCaller } from "./surface";
import * as shares from "@/lib/deploy/wireguard/share-service";

const STATUS: Record<shares.ShareRefusalCode, number> = {
    notFound: 404,
    noServer: 404,
    httpHere: 400,
    noDomain: 409,
    nameTaken: 409,
    name: 400,
    notMember: 403,
    pickOrg: 400,
    tooMany: 409,
    slowDown: 429,
    full: 409,
    noAddress: 409,
    unreachable: 502,
    edge: 409,
    leftover: 502
};

/** A refusal as the API says it: its status and the sentence the CLI prints. */
function refused(caught: unknown): never {
    if (caught instanceof shares.ShareRefusal) {
        const code = caught.code;
        const words = shares.SHARE_REFUSAL_WORDS[code].replace(
            /\{(\w+)\}/g,
            (_, key: string) => caught.params[key] ?? ""
        );
        throw new DeployApiRefusal(STATUS[code], words);
    }
    throw caught;
}

function gate(caller: DeployCaller): void {
    requireScope(caller, "deploy.manage");
    if (caller.projectId) throw new DeployApiRefusal(403, "A project key cannot share ports.");
}

export const shareIdSchema = z.string().uuid();

export async function listSharesFor(caller: DeployCaller) {
    gate(caller);
    return shares.listShares(caller.userId);
}

export async function openShareFor(caller: DeployCaller, body: unknown) {
    gate(caller);
    const input = shareCreateSchema.parse(body);
    let opened: Awaited<ReturnType<typeof shares.openShare>>;
    try {
        opened = await shares.openShare(caller.userId, {
            port: input.port,
            protocol: input.protocol,
            name: input.name,
            access: input.access,
            password: input.password,
            orgId: input.orgId,
            expiresIn: input.expiresIn,
            keep: input.keep,
            serverId: input.serverId,
            origin: input.origin,
            originLabel: input.originLabel,
            publicKey: input.publicKey
        });
    } catch (caught) {
        refused(caught);
    }
    await recordAudit({
        actorId: caller.userId,
        action: "deploy.share.open",
        targetType: "portShare",
        targetId: opened.id,
        metadata: { name: opened.name, protocol: opened.protocol, access: input.access, port: input.port }
    });
    return opened;
}

export async function stopShareFor(caller: DeployCaller, id: string) {
    gate(caller);
    const shareId = shareIdSchema.parse(id);
    try {
        await shares.stopShare(caller.userId, shareId);
    } catch (caught) {
        refused(caught);
    }
    await recordAudit({
        actorId: caller.userId,
        action: "deploy.share.stop",
        targetType: "portShare",
        targetId: shareId
    });
}

export async function heartbeatFor(caller: DeployCaller, id: string) {
    gate(caller);
    return shares.heartbeatShare(caller.userId, shareIdSchema.parse(id));
}
