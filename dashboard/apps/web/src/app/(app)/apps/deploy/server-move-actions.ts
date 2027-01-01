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
import * as standbys from "@/lib/server-moves/standby";
import * as servers from "@/lib/service-servers/service";
import type { SpreadProblem } from "@/lib/service-servers/plan";
import { refuseWhileMoving } from "@/lib/server-moves/hooks";
import * as deployService from "@/lib/deploy-service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import type { MoveForecast, MoveRefusal } from "@/lib/server-moves/plan";
import type { StandbyProblem } from "@/lib/server-moves/standby-plan";
import { requireApplicationAccess, requireDatabaseAccess } from "@/lib/deploy-project-access";

const DEPLOY_PATH = "/apps/deploy";

const applicationSchema = z.string().uuid();
const moveSchema = z.object({
    applicationId: z.string().uuid(),
    serverId: z.union([z.literal("local"), z.string().uuid()])
});

export type MoveReply = { refused?: MoveRefusal; detail?: string; error?: string };

async function access(applicationId: string) {
    const user = await requirePermission("deploy.manage");
    const { ownerId } = await requireApplicationAccess(applicationId, user.id, "service.configure");
    return { userId: user.id, ownerId };
}

/** What the service's server cards show: its latest move, its backup server and the
 *  others it runs on. */
export async function serverMoveAction(
    applicationId: string
): Promise<{
    move: moves.ServerMoveView | null;
    standby?: standbys.StandbyView | null;
    servers?: servers.ServiceServersView | null;
    error?: string;
}> {
    const parsed = applicationSchema.safeParse(applicationId);
    if (!parsed.success) return { move: null, error: await reply("service.serverFailed") };
    try {
        const { ownerId } = await access(parsed.data);
        const [move, standby, others] = await Promise.all([
            moves.serverMoveView(parsed.data, ownerId),
            standbys.standbyView(parsed.data, ownerId),
            servers.serviceServersView(parsed.data, ownerId)
        ]);
        return { move, standby, servers: others };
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
        if ("refused" in result) return { refused: result.refused, detail: result.detail };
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

const standbySchema = z.object({
    applicationId: z.string().uuid(),
    serverId: z.union([z.literal("local"), z.string().uuid()]).nullable()
});

/** Choose the server that takes over when the service's own goes down, or none. */
export async function setStandbyAction(
    applicationId: string,
    serverId: string | null
): Promise<{ refused?: StandbyProblem; error?: string }> {
    const parsed = standbySchema.safeParse({ applicationId, serverId });
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const { userId, ownerId } = await access(parsed.data.applicationId);
        const refused = await standbys.setStandby({ ...parsed.data, ownerId, actorId: userId });
        if (refused === "missing") return { error: await reply("service.serverFailed") };
        return refused ? { refused } : {};
    } catch (caught) {
        console.error("polaris: a backup server could not be set:", caught);
        return { error: await reply("service.serverFailed") };
    }
}

/** Run the service on one more server, all of them answering its addresses. */
export async function addServiceServerAction(
    applicationId: string,
    serverId: string
): Promise<{ refused?: SpreadProblem; error?: string }> {
    const parsed = moveSchema.safeParse({ applicationId, serverId: serverId || "local" });
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const { userId, ownerId } = await access(parsed.data.applicationId);
        const refused = await servers.addServer({ ...parsed.data, ownerId, actorId: userId });
        if (refused === "missing") return { error: await reply("service.serverFailed") };
        return refused ? { refused } : {};
    } catch (caught) {
        console.error("polaris: a service could not be given another server:", caught);
        return { error: await reply("service.serverFailed") };
    }
}

const removeServerSchema = z.object({
    applicationId: z.string().uuid(),
    id: z.string().uuid()
});

/** Stop running the service on one of its other servers. */
export async function removeServiceServerAction(
    applicationId: string,
    id: string
): Promise<{ error?: string }> {
    const parsed = removeServerSchema.safeParse({ applicationId, id });
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const { userId, ownerId } = await access(parsed.data.applicationId);
        const done = await servers.removeServer({ ...parsed.data, ownerId, actorId: userId });
        return done ? {} : { error: await reply("service.serverFailed") };
    } catch (caught) {
        console.error("polaris: a service could not be taken off a server:", caught);
        return { error: await reply("service.serverFailed") };
    }
}

async function databaseAccess(databaseId: string) {
    const user = await requirePermission("deploy.manage");
    const { ownerId } = await requireDatabaseAccess(databaseId, user.id, "databases.manage");
    return { userId: user.id, ownerId };
}

/** A database's latest move to another server. */
export async function databaseMoveAction(
    databaseId: string
): Promise<{ move: moves.ServerMoveView | null; error?: string }> {
    const parsed = z.string().uuid().safeParse(databaseId);
    if (!parsed.success) return { move: null, error: await reply("service.serverFailed") };
    try {
        const { ownerId } = await databaseAccess(parsed.data);
        return { move: await moves.serverMoveView(parsed.data, ownerId) };
    } catch {
        return { move: null, error: await reply("service.serverFailed") };
    }
}

/** Move a database to another server while whoever connects waits. */
export async function startDatabaseMoveAction(
    databaseId: string,
    serverId: string
): Promise<MoveReply> {
    const parsed = z
        .object({ databaseId: z.string().uuid(), serverId: moveSchema.shape.serverId })
        .safeParse({ databaseId, serverId });
    if (!parsed.success) return { error: await reply("service.serverFailed") };
    try {
        const { userId, ownerId } = await databaseAccess(parsed.data.databaseId);
        const { startDatabaseMove } = await import("@/lib/server-moves/database");
        const result = await startDatabaseMove({ ...parsed.data, ownerId, actorId: userId });
        if ("refused" in result) return { refused: result.refused, detail: result.detail };
        revalidatePath(DEPLOY_PATH);
        return {};
    } catch (caught) {
        console.error("polaris: a database could not be moved:", caught);
        return { error: await reply("service.serverFailed") };
    }
}

const forecastSchema = z.object({
    kind: z.enum(["service", "database"]),
    id: z.string().uuid(),
    serverId: moveSchema.shape.serverId
});

/** What moving would be like, asked when another server is picked and before pressing. Null
 *  when it could not be found out, which never stops anybody from pressing. */
export async function moveForecastAction(
    kind: "service" | "database",
    id: string,
    serverId: string
): Promise<MoveForecast | null> {
    const parsed = forecastSchema.safeParse({ kind, id, serverId: serverId || "local" });
    if (!parsed.success) return null;
    const to = parsed.data.serverId;
    try {
        if (parsed.data.kind === "service") {
            const { ownerId } = await access(parsed.data.id);
            const asked = { applicationId: parsed.data.id, ownerId, serverId: to };
            return await moves.serverMoveForecast(asked);
        }
        const { ownerId } = await databaseAccess(parsed.data.id);
        const { databaseMoveForecast } = await import("@/lib/server-moves/database");
        return await databaseMoveForecast({ databaseId: parsed.data.id, ownerId, serverId: to });
    } catch (caught) {
        console.error("polaris: a move could not be looked at first:", caught);
        return null;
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
