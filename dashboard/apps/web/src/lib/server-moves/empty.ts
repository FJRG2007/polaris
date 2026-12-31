/**
 * Emptying a server: every service on it is moved to another one, one after the other
 * and each while it keeps running, so the machine can be repaired, replaced or let go.
 *
 * What somebody asked for is a setting and a pass carries it on, so an update of Polaris
 * in the middle costs nothing. It stays asked for until it is called off: a service that
 * is started there meanwhile is moved as well.
 *
 * Server-only.
 */

import { z } from "zod";
import * as plan from "./plan";
import { prisma } from "@polaris/db";
import { startServerMove, type StartResult } from "./service";
import { LOCAL_MACHINE } from "@/lib/deploy/image-store-lock";
import { getSetting, setSetting, swapSetting } from "@/lib/setting-store";

const KEY = "servers.emptying.";

/** Refusals that end by themselves: the service is asked about again on the next pass. */
const PASSING: readonly plan.MoveRefusal[] = [
    "busy",
    "deploying",
    "new-server-away",
    "old-server-away"
];

const recordSchema = z.object({
    /** The machine everything goes to: this one, or a server's id. */
    to: z.string().min(1).max(64),
    actorId: z.string().uuid(),
    since: z.string().datetime(),
    /** What cannot be moved, and why. */
    stays: z.record(z.string(), z.object({ code: z.string(), detail: z.string().optional() })).default({})
});
type Emptying = z.infer<typeof recordSchema>;

function read(raw: string | null): Emptying | null {
    if (!raw) return null;
    try {
        return recordSchema.safeParse(JSON.parse(raw)).data ?? null;
    } catch {
        return null;
    }
}

/** The targets that are this machine: each owner has one of their own for it. */
const on = (machine: string) =>
    machine === LOCAL_MACHINE ? { kind: "local" } : { hostId: machine };

interface Movable {
    readonly kind: "application" | "database";
    readonly id: string;
    readonly name: string;
    readonly ownerId: string;
}

/** Everything that runs there. The services first: each database then has fewer calls
 *  to carry while it is the one on its way. */
async function servicesOn(machine: string): Promise<Movable[]> {
    const [apps, databases] = await Promise.all([appsOn(machine), databasesOn(machine)]);
    const plain = (kind: Movable["kind"], rows: typeof apps | typeof databases): Movable[] =>
        rows.map(({ id, name, environment }) => ({
            kind,
            id,
            name,
            ownerId: environment.project.ownerId
        }));
    return [...plain("application", apps), ...plain("database", databases)];
}

/** An instance with those inside it as one: they go together. */
function databasesOn(machine: string) {
    return prisma.managedDatabase.findMany({
        where: { target: on(machine), binnedAt: null, parentId: null, provider: "" },
        select: {
            id: true,
            name: true,
            environment: { select: { project: { select: { ownerId: true } } } }
        },
        orderBy: [{ name: "asc" }, { id: "asc" }]
    });
}

function appsOn(machine: string) {
    return prisma.application.findMany({
        where: { target: on(machine), binnedAt: null },
        select: {
            id: true,
            name: true,
            environment: { select: { project: { select: { ownerId: true } } } }
        },
        orderBy: [{ name: "asc" }, { id: "asc" }]
    });
}

/** The latest move of each service that left, or tried to leave, this machine since. */
async function movesSince(machine: string, since: Date) {
    const targets = await prisma.deployTarget.findMany({
        where: on(machine),
        select: { id: true }
    });
    const rows = await prisma.serverMove.findMany({
        where: {
            fromTargetId: { in: targets.map((one) => one.id) },
            OR: [{ openKey: { not: null } }, { createdAt: { gte: since } }]
        },
        orderBy: { createdAt: "asc" }
    });
    return new Map(rows.map((row) => [row.applicationId, row]));
}

// ---------------------------------------------------------------------------
// Asking for it
// ---------------------------------------------------------------------------

/** Start emptying a machine. False when it cannot: onto itself, or onto one that is
 *  being emptied too, which would send everything back and forth. */
export async function startEmptying(input: {
    readonly machine: string;
    readonly to: string;
    readonly actorId: string;
}): Promise<"same-server" | "emptied-too" | null> {
    if (input.machine === input.to) return "same-server";
    if (await getSetting(KEY + input.to)) return "emptied-too";
    const record: Emptying = {
        to: input.to,
        actorId: input.actorId,
        since: new Date().toISOString(),
        stays: {}
    };
    await setSetting(KEY + input.machine, JSON.stringify(record));
    void carryOn(input.machine).catch((error: unknown) =>
        console.error("polaris: a server could not start being emptied:", error)
    );
    return null;
}

/** Call it off. A service that is on its way arrives; nothing else leaves. */
export async function stopEmptying(machine: string): Promise<void> {
    await setSetting(KEY + machine, null);
}

// ---------------------------------------------------------------------------
// Carrying it on
// ---------------------------------------------------------------------------

async function leave(one: Movable, record: Emptying): Promise<StartResult> {
    const where = {
        ownerId: one.ownerId,
        actorId: record.actorId,
        serverId: record.to === LOCAL_MACHINE ? "local" : record.to
    };
    if (one.kind === "application") return startServerMove({ ...where, applicationId: one.id });
    const { startDatabaseMove } = await import("./database");
    return startDatabaseMove({ ...where, databaseId: one.id });
}

/** Move the next service that can go. One at a time: each copies its files over the
 *  same line, and what is left keeps its share of the machine. */
async function carryOn(machine: string): Promise<void> {
    const raw = await getSetting(KEY + machine);
    const record = read(raw);
    if (!raw || !record) return;
    const moves = await movesSince(machine, new Date(record.since));
    const busy = [...moves.values()].some((move) => move.openKey && move.state !== "settling");
    if (busy) return;
    const stays = { ...record.stays };
    for (const app of await servicesOn(machine)) {
        const last = moves.get(app.id);
        // Failed since it was asked: it stays until somebody asks again.
        if (stays[app.id] || last?.openKey || last?.state === "failed") continue;
        const answer = await leave(app, record).catch((error: unknown) => {
            // One that cannot even be asked about does not keep the others here.
            console.error("polaris: a service could not leave a server:", error);
            return null;
        });
        if (!answer) continue;
        if ("id" in answer) break;
        if ("done" in answer || PASSING.includes(answer.refused)) continue;
        stays[app.id] = {
            code: answer.refused,
            ...(answer.detail ? { detail: answer.detail } : {})
        };
    }
    // Only over what was read: calling it off meanwhile wins.
    if (Object.keys(stays).length > Object.keys(record.stays).length)
        await swapSetting(KEY + machine, raw, JSON.stringify({ ...record, stays }));
}

export async function sweepEmptying(): Promise<number> {
    const rows = await prisma.setting.findMany({
        where: { key: { startsWith: KEY } },
        select: { key: true }
    });
    for (const { key } of rows)
        await carryOn(key.slice(KEY.length)).catch((error: unknown) =>
            console.error("polaris: a server could not go on being emptied:", error)
        );
    return rows.length;
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export interface EmptyingView {
    /** Where everything goes; null while nobody asked. This machine has no name. */
    readonly to: { readonly machine: string; readonly name: string } | null;
    /** Services still on the machine, the one on its way included. */
    readonly left: number;
    readonly moved: number;
    /** The service on its way. */
    readonly moving: string | null;
    readonly stays: readonly {
        readonly id: string;
        readonly name: string;
        readonly problem: plan.MoveProblem;
    }[];
}

export async function emptyingView(machine: string): Promise<EmptyingView> {
    const [raw, apps] = await Promise.all([getSetting(KEY + machine), servicesOn(machine)]);
    const record = read(raw);
    const plain = { left: apps.length };
    if (!record) return { ...plain, to: null, moved: 0, moving: null, stays: [] };
    const [moves, host] = await Promise.all([
        movesSince(machine, new Date(record.since)),
        record.to === LOCAL_MACHINE
            ? null
            : prisma.host.findUnique({ where: { id: record.to }, select: { name: true } })
    ]);
    const nameOf = new Map(apps.map((app) => [app.id, app.name]));
    const under = [...moves.values()].find((move) => move.openKey && move.state !== "settling");
    const stays = apps.flatMap((app) => {
        const refused = record.stays[app.id];
        const move = moves.get(app.id);
        const problem =
            refused ??
            (move?.state === "failed"
                ? (plan.readProblem(move.error) ?? { code: "unexpected" })
                : null);
        return problem ? [{ id: app.id, name: app.name, problem: problem as plan.MoveProblem }] : [];
    });
    return {
        ...plain,
        to: { machine: record.to, name: host?.name ?? "" },
        moved: [...moves.values()].filter((move) => move.switchedAt).length,
        moving: under ? (nameOf.get(under.applicationId) ?? null) : null,
        stays
    };
}
