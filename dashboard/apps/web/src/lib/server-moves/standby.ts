/**
 * A service's backup server: kept ready while everything is fine, and started by
 * itself when the service's own server stops answering.
 *
 * Ready means the image of the release now serving is on it, and the lifetime of the
 * DNS records Polaris writes is already short. A server counts as down when neither
 * its SSH nor its web ports answer for a minute while something else does, so Polaris
 * losing its own network starts nothing. Only services with no files on their server
 * are taken: two copies of one for a while cost nothing, which is what makes acting
 * alone safe. The rest is the move in `service.ts`, which also takes the old copy down
 * once its server is back; that server is then the backup of the new one.
 *
 * Server-only.
 */

import { copyImage } from "./image";
import { neighborsOf } from "./neighbors";
import { isIP } from "node:net";
import * as plan from "./standby-plan";
import { isPrivateIp } from "@polaris/core";
import { probeTcp } from "@/lib/server-status";
import { isReleaseImage } from "@polaris/deploy";
import { prisma, type Prisma } from "@polaris/db";
import { readNames, type MovingName } from "./plan";
import { startOnStandby, targetFor } from "./service";
import type { TargetRow } from "@/lib/deploy/runtime";
import { planNames, restoreLifetimes } from "./names";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { LINE_TARGETS } from "@/lib/connectivity/line-samples";
import { notifyOperators } from "@/lib/notifications/operators";

const HOST = { select: { id: true, name: true, address: true, port: true } } as const;
const APP = {
    environment: { include: { project: true } },
    target: { include: { host: HOST } },
    volumes: { select: { id: true } }
} as const satisfies Prisma.ApplicationInclude;
const ROW = {
    target: { include: { host: HOST } },
    application: { include: APP }
} as const satisfies Prisma.ServerStandbyInclude;
type Row = Prisma.ServerStandbyGetPayload<{ include: typeof ROW }>;
type Target = Row["target"];

/** Empty for the server Polaris runs on, which every reader names in its own words. */
const labelOf = (target: Target) =>
    target.kind === "local" ? "" : (target.host?.name ?? target.name);

/** Whether anything on a server answers: Polaris's own way in, or its web ports. */
async function answers(target: Target): Promise<boolean> {
    if (target.kind === "local") return true;
    const { host } = target;
    if (!host) return false;
    const tries = await Promise.all(
        [...new Set([host.port, 443, 80])].map((port) => probeTcp(host.address, port))
    );
    return tries.some((one) => one.detail === null);
}

/** Whether the silence is the server's and not Polaris's own network. */
async function hearsAnything(home: Target, standby: Target): Promise<boolean> {
    if (standby.kind !== "local") return answers(standby);
    // One on the same network needs no internet to be reached.
    if (home.host && isIP(home.host.address) && isPrivateIp(home.host.address)) return true;
    const tries = await Promise.all(LINE_TARGETS.map((one) => probeTcp(one.host, one.port)));
    return tries.some((one) => one.detail === null);
}

/** Write to the row only while it is still about the same server. */
async function save(
    row: Row,
    data: Prisma.ServerStandbyUncheckedUpdateManyInput
): Promise<void> {
    await prisma.serverStandby.updateMany({ where: { id: row.id, targetId: row.targetId }, data });
}

// ---------------------------------------------------------------------------
// Ready
// ---------------------------------------------------------------------------

/** The addresses as they are now, each remembering the lifetime its record had before
 *  the first time it was shortened. */
export function carryLifetimes(
    now: readonly MovingName[],
    before: readonly MovingName[]
): MovingName[] {
    return now.map((name) => {
        const known = before.find((one) => one.hostname === name.hostname && one.how === name.how);
        return known ? { ...name, ttl: Math.max(name.ttl, known.ttl) } : name;
    });
}

async function serving(app: { readonly currentDeploymentId: string | null }) {
    const live = app.currentDeploymentId
        ? await prisma.deployment.findUnique({
              where: { id: app.currentDeploymentId },
              select: { imageTag: true, imageKept: true }
          })
        : null;
    return live?.imageKept && live.imageTag && isReleaseImage(live.imageTag) ? live.imageTag : null;
}

async function prepare(row: Row, image: string | null): Promise<void> {
    const app = row.application;
    const beside = await neighborsOf({ ...app, ownerId: row.ownerId });
    if (beside.length > 0) return save(row, { error: "neighbors", checkedAt: new Date() });
    const copied =
        image !== null &&
        (await copyImage(app.target as TargetRow, row.target as TargetRow, row.ownerId, image));
    if (!copied) return save(row, { error: "no-image", checkedAt: new Date() });
    const { ownerId, orgId } = app.environment.project;
    const names = await planNames({
        applicationId: app.id,
        owner: { ownerId, orgId },
        from: app.target,
        to: row.target
    });
    await save(row, {
        imageTag: image,
        checkedAt: new Date(),
        error: null,
        names: JSON.stringify(carryLifetimes(names, readNames(row.names)))
    });
}

/** One at a time in this process: each may carry an image of gigabytes, and the pass
 *  that notices a server going down must not wait for it. */
let preparing = false;

async function keepReady(row: Row, now: number): Promise<void> {
    if (preparing) return;
    const image = await serving(row.application);
    const since = row.checkedAt ? now - row.checkedAt.getTime() : Number.POSITIVE_INFINITY;
    // A new release is carried at once; what failed waits a little.
    const wait = row.error ? plan.TRY_AGAIN_MS : image === row.imageTag ? plan.RECHECK_MS : 0;
    if (since < wait || preparing) return;
    preparing = true;
    void prepare(row, image)
        .catch(async (error: unknown) => {
            console.error("polaris: a backup server could not be made ready:", error);
            await save(row, { error: "standby-away", checkedAt: new Date() }).catch(() => undefined);
        })
        .finally(() => {
            preparing = false;
        });
}

// ---------------------------------------------------------------------------
// Down
// ---------------------------------------------------------------------------

async function tell(
    app: Row["application"],
    from: string,
    to: string,
    started: boolean
): Promise<void> {
    await notifyOperators({
        permission: "system.manage",
        event: "server.failover",
        title: "",
        body: "",
        say: (t) => {
            const words = {
                service: app.name,
                from: from || t("overload.thisServer"),
                to: to || t("overload.thisServer")
            };
            return started
                ? { title: t("failover.title", words), body: t("failover.body", words) }
                : {
                      title: t("failover.failedTitle", words),
                      body: t("failover.failedBody", words)
                  };
        },
        level: started ? "warning" : "danger",
        href: "/apps/deploy",
        metadata: { applicationId: app.id },
        condition: `failover:${app.id}`
    });
}

/** Look at one service. `alive` answers for its own server, asked once per pass. */
async function watchOne(
    row: Row,
    alive: (target: Target) => Promise<boolean>,
    now: number
): Promise<void> {
    const app = row.application;
    const move = await prisma.serverMove.findFirst({
        where: { applicationId: app.id },
        orderBy: { createdAt: "desc" }
    });
    // It lives on its backup now, by itself or because somebody moved it there: the
    // server it came from is the backup from here.
    if (app.targetId === row.targetId && move?.toTargetId === row.targetId) {
        await save(row, {
            targetId: move.fromTargetId,
            imageTag: null,
            checkedAt: null,
            missedSince: null,
            error: null,
            tookOverAt: move.lost ? move.switchedAt : null,
            tookOverFrom: move.lost ? move.fromLabel : null
        });
        if (move.lost) await tell(app, move.fromLabel, move.toLabel, true);
        return;
    }
    if (move?.openKey && move.state !== "settling") return;
    if (!app.currentDeploymentId || app.desiredState === "stopped") return;
    const refusal = plan.standbyRefusal({ ...app, standby: row.target });
    if (refusal) {
        if (row.error !== refusal) await save(row, { error: refusal, missedSince: null });
        return;
    }
    if (await alive(app.target)) {
        if (row.missedSince) await save(row, { missedSince: null, error: null });
        else await keepReady(row, now);
        return;
    }
    // Started alone it would answer without its database, and stay parted from it.
    if (row.error === "neighbors") return;
    if (!row.missedSince) return save(row, { missedSince: new Date(now) });
    const failed =
        move?.lost && move.state === "failed" && move.createdAt > row.missedSince ? move : null;
    if (failed && row.error !== "not-started") {
        await save(row, { error: "not-started" });
        await tell(app, labelOf(app.target), labelOf(row.target), false);
    }
    const { missedSince } = row;
    if (!plan.shouldTakeOver({ missedSince, failedAt: failed?.updatedAt ?? null, now })) return;
    if (!(await hearsAnything(app.target, row.target))) return;
    await startOnStandby({
        id: app.id,
        ownerId: row.ownerId,
        actorId: row.actorId,
        currentDeploymentId: app.currentDeploymentId,
        from: { id: app.targetId, label: labelOf(app.target) },
        to: { id: row.targetId, label: labelOf(row.target) }
    });
}

/** Services looked at side by side: a silent server holds each for three seconds. */
const SIDE_BY_SIDE = 8;

/** Every service with a backup server. */
export async function sweepStandbys(now = Date.now()): Promise<number> {
    const rows = await prisma.serverStandby.findMany({
        where: { application: { binnedAt: null } },
        include: ROW,
        orderBy: { id: "asc" }
    });
    const asked = new Map<string, Promise<boolean>>();
    const alive = (target: Target) => {
        const known = asked.get(target.id) ?? answers(target);
        asked.set(target.id, known);
        return known;
    };
    const queue = [...rows];
    await Promise.all(
        Array.from({ length: SIDE_BY_SIDE }, async () => {
            for (let row = queue.shift(); row; row = queue.shift())
                await watchOne(row, alive, now).catch((error: unknown) =>
                    console.error("polaris: a backup server could not be looked at:", error)
                );
        })
    );
    return rows.length;
}

// ---------------------------------------------------------------------------
// The setting
// ---------------------------------------------------------------------------

export interface StandbyView {
    /** "local" or a host id; null while there is none. */
    readonly serverId: string | null;
    readonly serverName: string;
    readonly state: "off" | "preparing" | "ready" | "down" | "problem";
    readonly problem: plan.StandbyProblem | null;
    /** Why this service cannot have one, or null. */
    readonly refusal: plan.StandbyProblem | null;
    /** Addresses that go on leading to the old server until somebody changes them. */
    readonly byHand: readonly string[];
    readonly tookOver: { readonly from: string; readonly at: string } | null;
}

function stateOf(row: Omit<Row, "application">, problem: plan.StandbyProblem | null) {
    if (problem) return "problem" as const;
    if (row.missedSince) return "down" as const;
    return row.imageTag ? ("ready" as const) : ("preparing" as const);
}

async function own(applicationId: string, ownerId: string) {
    return prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: { ...APP, standby: { include: { target: ROW.target } } }
    });
}

export async function standbyView(
    applicationId: string,
    ownerId: string
): Promise<StandbyView | null> {
    const app = await own(applicationId, ownerId);
    if (!app) return null;
    const row = app.standby;
    const refusal = plan.standbyRefusal({
        ...app,
        standby: row?.target ?? { id: "", runtime: "compose" }
    });
    if (!row)
        return {
            serverId: null,
            serverName: "",
            state: "off",
            problem: null,
            refusal,
            byHand: [],
            tookOver: null
        };
    const problem = refusal ?? plan.readStandbyProblem(row.error);
    return {
        serverId: row.target.kind === "local" ? "local" : row.target.hostId,
        serverName: labelOf(row.target),
        state: stateOf(row, problem),
        problem,
        refusal,
        byHand: readNames(row.names)
            .filter((name) => name.how === "manual" || name.how === "replaced")
            .map((name) => name.hostname),
        tookOver: row.tookOverAt
            ? { from: row.tookOverFrom ?? "", at: row.tookOverAt.toISOString() }
            : null
    };
}

/** Choose the backup server, or none. Answers why not when it cannot have it. */
export async function setStandby(input: {
    readonly applicationId: string;
    readonly ownerId: string;
    readonly actorId: string;
    readonly serverId: string | null;
}): Promise<plan.StandbyProblem | "missing" | null> {
    const app = await own(input.applicationId, input.ownerId);
    if (!app) return "missing";
    if (input.serverId === null) {
        await prisma.serverStandby.deleteMany({ where: { applicationId: app.id } });
        const { ownerId, orgId } = app.environment.project;
        await restoreLifetimes(readNames(app.standby?.names ?? null), { ownerId, orgId });
    } else {
        const target = await targetFor(input.serverId, input.ownerId);
        if (!target) return "missing";
        const refusal = plan.standbyRefusal({ ...app, standby: target });
        if (refusal) return refusal;
        if (app.standby?.targetId === target.id) return null;
        const beside = await neighborsOf({ ...app, ownerId: input.ownerId });
        if (beside.length > 0) return "neighbors";
        const fresh = {
            targetId: target.id,
            actorId: input.actorId,
            imageTag: null,
            checkedAt: null,
            missedSince: null,
            error: null
        };
        await prisma.serverStandby.upsert({
            where: { applicationId: app.id },
            create: { applicationId: app.id, ownerId: input.ownerId, ...fresh },
            update: fresh
        });
    }
    await recordDeployAudit({
        actorId: input.actorId,
        action: "deploy.app.standby",
        targetType: "application",
        targetId: app.id,
        metadata: { serverId: input.serverId }
    });
    return null;
}
