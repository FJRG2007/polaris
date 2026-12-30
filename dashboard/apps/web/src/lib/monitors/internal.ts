/**
 * The kinds judged from what Polaris already runs: a group of monitors, one of
 * its databases, one of its apps' containers. Each is read as the monitor's
 * author, so it reaches nothing they could not.
 *
 * Server-only.
 */

import { readinessCommand } from "@polaris/core";
import { prisma } from "@polaris/db";
import type { CheckOutcome } from "./checks";
import { groupMembers, groupUp } from "./kinds";

/** How long a database has to answer. */
const DATABASE_MS = 10_000;

export interface InternalCheck {
    readonly kind: string;
    readonly target: string;
    readonly variant?: string;
    readonly createdById?: string | null;
}

const up = (latencyMs: number | null = null): CheckOutcome => ({
    ok: true,
    latencyMs,
    error: null
});
const down = (error: NonNullable<CheckOutcome["error"]>): CheckOutcome => ({
    ok: false,
    latencyMs: null,
    error
});

/** Null when there is nothing to judge yet. */
export async function internalOutcome(row: InternalCheck): Promise<CheckOutcome | null> {
    if (row.kind === "group") {
        const members = await prisma.statusCheck.findMany({
            where: { id: { in: groupMembers(row.target) }, enabled: true },
            select: { lastStatus: true }
        });
        const holds = groupUp(row.variant ?? "all", members.map((member) => member.lastStatus));
        return holds === null ? null : holds ? up() : down("membersDown");
    }
    const owner = row.createdById;
    if (!owner) return down("notRunning");
    if (row.kind === "container") {
        const { readAppContainerState } = await import("@/lib/app-container-metrics");
        const state = await readAppContainerState(row.target, owner);
        return state === "running" ? up() : down("notRunning");
    }
    const started = Date.now();
    try {
        const { instanceContext, withPorts, runWithin } = await import("@/lib/database-ops/ops");
        const context = await instanceContext(row.target, owner);
        const command = readinessCommand({
            engine: context.engine,
            username: context.admin.username,
            password: context.admin.password
        });
        const answer = await withPorts(context, (ports) =>
            runWithin(ports, context.container, command.argv, DATABASE_MS)
        );
        return answer.code === 0 ? up(Date.now() - started) : down("refused");
    } catch {
        return down("notRunning");
    }
}

/** What a database, container or group monitor is called when it was given no
 *  name of its own: its target is an id nobody can read. */
export async function internalName(kind: string, target: string): Promise<string> {
    const where = { id: target };
    const select = { name: true } as const;
    if (kind === "database") {
        return (await prisma.managedDatabase.findUnique({ where, select }))?.name ?? "";
    }
    if (kind === "container") {
        return (await prisma.application.findUnique({ where, select }))?.name ?? "";
    }
    const first = await prisma.statusCheck.findFirst({
        where: { id: { in: groupMembers(target) } },
        select: { name: true, target: true }
    });
    return first ? `${first.name || first.target} +${groupMembers(target).length - 1}` : "";
}

/** Whether `ownerId` may point a monitor at this target. */
export async function mayWatch(
    kind: string,
    target: string,
    ownerId: string
): Promise<boolean> {
    if (kind === "database") {
        const found = await prisma.managedDatabase.count({
            where: { id: target, environment: { project: { ownerId } } }
        });
        return found > 0;
    }
    if (kind === "container") {
        const found = await prisma.application.count({
            where: { id: target, environment: { project: { ownerId } } }
        });
        return found > 0;
    }
    if (kind === "group") {
        const members = groupMembers(target);
        const found = await prisma.statusCheck.count({
            where: { id: { in: members }, kind: { not: "group" } }
        });
        return found === members.length;
    }
    return true;
}
