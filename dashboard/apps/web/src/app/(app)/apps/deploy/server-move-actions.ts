"use server";

/**
 * Moving a service to another server. Every action asks for `service.configure` on
 * the service, the same as the rest of its settings; lib/server-moves does the work.
 */

import { z } from "zod";
import { reply } from "./reply";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import * as moves from "@/lib/server-moves/service";
import { refuseWhileMoving } from "@/lib/server-moves/hooks";
import * as deployService from "@/lib/deploy-service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import type { MoveRefusal } from "@/lib/server-moves/plan";
import { requireApplicationAccess } from "@/lib/deploy-project-access";

const DEPLOY_PATH = "/apps/deploy";

const applicationSchema = z.string().uuid();
const moveSchema = z.object({
    applicationId: z.string().uuid(),
    serverId: z.union([z.literal("local"), z.string().uuid()])
});

export type MoveReply = { refused?: MoveRefusal; error?: string };

async function access(applicationId: string) {
    const user = await requirePermission("deploy.manage");
    const { ownerId } = await requireApplicationAccess(applicationId, user.id, "service.configure");
    return { userId: user.id, ownerId };
}

/** What the service's server card shows: its latest move, or nothing. */
export async function serverMoveAction(
    applicationId: string
): Promise<{ move: moves.ServerMoveView | null; error?: string }> {
    const parsed = applicationSchema.safeParse(applicationId);
    if (!parsed.success) return { move: null, error: await reply("service.serverFailed") };
    try {
        const { ownerId } = await access(parsed.data);
        return { move: await moves.serverMoveView(parsed.data, ownerId) };
    } catch {
        return { move: null, error: await reply("service.serverFailed") };
    }
}

/** Start moving the service while it keeps running. */
export async function startServerMoveAction(
    applicationId: string,
    serverId: string
): Promise<MoveReply> {
    const parsed = moveSchema.safeParse({ applicationId, serverId: serverId || "local" });
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const { userId, ownerId } = await access(parsed.data.applicationId);
        const result = await moves.startServerMove({ ...parsed.data, ownerId, actorId: userId });
        if ("refused" in result) return { refused: result.refused };
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        console.error("polaris: a service could not be moved:", caught);
        return { error: await reply("service.serverFailed") };
    }
}

/**
 * Stop the service where it is and start it on the other server, without its files:
 * what is left when the old server is gone, or when it cannot be moved running.
 */
export async function startOnServerAction(
    applicationId: string,
    serverId: string
): Promise<MoveReply> {
    const parsed = moveSchema.safeParse({ applicationId, serverId: serverId || "local" });
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const input = parsed.data;
        const { userId, ownerId } = await access(input.applicationId);
        await refuseWhileMoving(input.applicationId);
        await deployService.setApplicationServer(input.applicationId, ownerId, input.serverId);
        await recordDeployAudit({
            actorId: userId,
            action: "deploy.app.move",
            targetType: "application",
            targetId: input.applicationId,
            metadata: { serverId: input.serverId, files: false }
        });
        await deployService.deployApplication(input.applicationId, ownerId, userId);
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        return {
            error: caught instanceof Error ? caught.message : await reply("service.serverFailed")
        };
    }
}

/** Take the copy on the old server down now, without waiting for DNS. */
export async function finishServerMoveAction(applicationId: string): Promise<MoveReply> {
    const parsed = applicationSchema.safeParse(applicationId);
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const { ownerId } = await access(parsed.data);
        await moves.finishServerMove(parsed.data, ownerId);
        return {};
    } catch {
        return { error: await reply("service.serverFailed") };
    }
}
