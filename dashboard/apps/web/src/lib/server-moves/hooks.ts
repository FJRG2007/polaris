/**
 * What the deploy pipeline asks about a service being moved to another server.
 *
 * Every deploy passes here, so this file only reads the move's row: the worker, and
 * everything it needs to copy files, is loaded for a release that belongs to a move
 * and for no other.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { holdWhileCopying } from "@/lib/apps/install-copy-hold";
import type { AppDeployPlan, RuntimeContext } from "@polaris/deploy";

export type MoveRow = NonNullable<Awaited<ReturnType<typeof prisma.serverMove.findUnique>>>;

/** A release of a move that was given up meanwhile. It must neither start nor take
 *  over: the old copy is the service again. */
class MoveOver extends Error {
    public constructor() {
        super("The move this release belonged to has ended");
        this.name = "MoveOver";
    }
}

/** What is stopped for the last copy stays stopped until the move ends or is undone:
 *  nothing else may start it meanwhile. */
const holds = new Map<string, () => void>();

export function holdMoving(moveId: string, applicationId: string): void {
    if (holds.has(moveId)) return;
    void holdWhileCopying(
        [applicationId],
        () => new Promise<void>((resolve) => holds.set(moveId, resolve))
    );
}

export function releaseMoving(moveId: string): void {
    holds.get(moveId)?.();
    holds.delete(moveId);
}

/** The move a deployment is the new copy of, or null when it is an ordinary one.
 *  Asked by service rather than by deployment: the run can begin before the row
 *  carries its id. */
async function moveBehind(deploymentId: string): Promise<MoveRow | null> {
    const deployment = await prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { trigger: true, deployableId: true, targetId: true }
    });
    if (deployment?.trigger !== "move") return null;
    const row = await prisma.serverMove.findFirst({
        where: {
            openKey: deployment.deployableId,
            toTargetId: deployment.targetId,
            state: "releasing"
        }
    });
    if (!row || (row.deploymentId && row.deploymentId !== deploymentId)) throw new MoveOver();
    return row;
}

/** Right before a release's containers start: the last files of a move are brought
 *  there first. Any other release starts as it was going to. */
export async function filesMovedBeforeUp(
    deploymentId: string,
    deployPlan: AppDeployPlan,
    ctx: RuntimeContext
): Promise<RuntimeContext> {
    const row = await moveBehind(deploymentId);
    if (!row) {
        await reachesOthers(deploymentId, ctx);
        return ctx;
    }
    const { bringLastFilesFirst } = await import("./service");
    return bringLastFilesFirst(row, deployPlan, ctx);
}

/** What the service calls on other servers answers where it is about to start. A deploy
 *  is never stopped for it. */
async function reachesOthers(deploymentId: string, ctx: RuntimeContext): Promise<void> {
    try {
        const deployment = await prisma.deployment.findUnique({
            where: { id: deploymentId },
            select: { deployableId: true, deployableType: true, targetId: true }
        });
        if (deployment?.deployableType !== "application") return;
        const { openBeforeStart } = await import("@/lib/private-paths/service");
        await openBeforeStart(deployment.deployableId, deployment.targetId, (line) =>
            ctx.log(Buffer.from(line))
        );
    } catch (error) {
        console.error("polaris: the private paths of a deploy could not be looked at:", error);
    }
}

/** The releases left on the old server, off the service's own record: the move is
 *  what remembers them from here. */
export async function markOldReleases(applicationId: string, except: string | null): Promise<void> {
    await prisma.deployment.updateMany({
        where: {
            deployableType: "application",
            deployableId: applicationId,
            status: { in: ["running", "stopped"] },
            ...(except ? { id: { not: except } } : {})
        },
        data: { status: "removed", finishedAt: new Date() }
    });
    await prisma.domain.deleteMany({ where: { applicationId, kind: "release" } });
}

/**
 * The new copy is up: the service is that one from here on. One transaction, claimed
 * on the move still being at that point, so nothing ever reads the new server beside
 * the old release and a move that is being undone is never taken over.
 */
export async function takeOver(deploymentId: string): Promise<void> {
    const row = await moveBehind(deploymentId);
    if (!row) return;
    await prisma.$transaction(async (tx) => {
        const claimed = await tx.serverMove.updateMany({
            where: { id: row.id, state: "releasing" },
            data: { state: "settling", deploymentId, switchedAt: new Date(), error: null }
        });
        if (claimed.count === 0) throw new MoveOver();
        await tx.application.update({
            where: { id: row.applicationId },
            data: { targetId: row.toTargetId, currentDeploymentId: deploymentId, asleepSince: null }
        });
        await tx.volume.updateMany({
            where: { applicationId: row.applicationId },
            data: { targetId: row.toTargetId }
        });
    });
    await markOldReleases(row.applicationId, deploymentId);
    releaseMoving(row.id);
}

/** Refuse a deploy while the service is between two servers. */
export async function refuseWhileMoving(applicationId: string): Promise<void> {
    const open = await prisma.serverMove.findUnique({
        where: { openKey: applicationId },
        select: { state: true }
    });
    if (!open || open.state === "settling") return;
    const { getTranslations } = await import("@/lib/i18n/request");
    throw new Error((await getTranslations("deployService"))("server.move.busyDeploy"));
}

/** Where a service that is moving is still answered from, for the edge of the
 *  server it left: its release there, by application id. */
export async function leavingCopies(): Promise<
    { applicationId: string; targetId: string; deploymentId: string }[]
> {
    const rows = await prisma.serverMove.findMany({
        where: {
            state: "settling",
            running: true,
            // One that was stopped for its files answers through the new server.
            OR: [{ stoppedAt: null }, { front: "on" }]
        },
        select: { applicationId: true, fromTargetId: true, fromDeploymentId: true }
    });
    return rows.flatMap(({ applicationId, fromTargetId, fromDeploymentId }) =>
        fromDeploymentId
            ? [{ applicationId, targetId: fromTargetId, deploymentId: fromDeploymentId }]
            : []
    );
}
