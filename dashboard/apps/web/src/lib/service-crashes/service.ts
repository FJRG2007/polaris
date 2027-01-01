/**
 * Services and databases that keep going down, noticed within a minute: why, how many
 * times, and what they printed. Somebody is told when it keeps happening or when nothing
 * started it again, and told once more when it holds.
 *
 * Game servers are left to their own watch, which knows a slow first start from a crash.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { wordsFor } from "@/lib/notifications/notice-words";
import { notify } from "@/lib/notifications/dispatch";
import { isGameServerApp } from "@/lib/apps/catalog";
import * as activity from "@/lib/activity/activity";
import * as follow from "@/lib/follow/follow";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";
import { copiesOf } from "@/lib/deploy/replicas";
import { currentReleaseRef } from "@/lib/deploy/releases";
import { serviceContainers } from "@/lib/deploy/runtime-logs";
import { storageHeld } from "@/lib/storage-moves/hold";
import { describeDeployable } from "@/lib/notifications/deploy-events";
import { IN_FLIGHT_DEPLOY_STATUSES } from "@/lib/deploy/status";
import { LineSplitter, splitStamp } from "@/lib/deploy/log-chunks";
import { parseContainerState, type RuntimePorts } from "@polaris/deploy";
import { explainingLine, judge, type CrashReason, type CrashState, type Spell } from "./judge";

export type CrashKind = "application" | "database";

/** The history line for a run that ended by itself. Read by `service-history.ts`. */
export const CRASHED_ACTION = "crashed";

/** How much of its output is read for the line that explains it. */
const TAIL = 200;
/** How long a spell that is over is kept. */
const KEPT_MS = 30 * 24 * 3_600_000;

interface Watched {
    readonly kind: CrashKind;
    readonly id: string;
    readonly ownerId: string;
    readonly target: TargetRow;
    /** Set not to be started again once its program ends well. */
    readonly mayFinish: boolean;
    containers(ports: RuntimePorts): Promise<string[]>;
}

/** What each container read last: the engine's count, and whether it was down. In this
 *  process: a restart of Polaris costs one reading, never a wrong one. */
const readings = new Map<string, { serviceId: string; count: number; down: boolean }>();

/** Everything that is meant to be up right now and that nobody is working on. */
async function watched(): Promise<Watched[]> {
    const [apps, databases, deploying, moving, installs] = await Promise.all([
        prisma.application.findMany({
            where: {
                currentDeploymentId: { not: null },
                desiredState: "running",
                asleepSince: null,
                binnedAt: null
            },
            select: {
                id: true,
                slug: true,
                currentDeploymentId: true,
                restartPolicy: true,
                replicas: true,
                target: true,
                environment: { select: { project: { select: { slug: true, ownerId: true } } } }
            }
        }),
        prisma.managedDatabase.findMany({
            where: { parentId: null, provider: "", status: "running", containerName: { not: "" } },
            select: {
                id: true,
                containerName: true,
                target: true,
                environment: { select: { project: { select: { ownerId: true } } } }
            }
        }),
        prisma.deployment.findMany({
            where: { status: { in: [...IN_FLIGHT_DEPLOY_STATUSES] } },
            select: { deployableId: true }
        }),
        prisma.serverMove.findMany({
            where: { openKey: { not: null } },
            select: { applicationId: true }
        }),
        prisma.installedApp.findMany({
            where: { applicationId: { not: null }, status: { not: "removed" } },
            select: { applicationId: true, catalogId: true }
        })
    ]);
    const busy = new Set([
        ...deploying.map((row) => row.deployableId),
        ...moving.map((row) => row.applicationId)
    ]);
    const games = new Set(
        installs.filter((row) => isGameServerApp(row.catalogId)).map((row) => row.applicationId)
    );
    return [
        ...apps
            .filter((app) => !busy.has(app.id) && !games.has(app.id) && !storageHeld(app.id))
            .map((app) => ({
                kind: "application" as const,
                id: app.id,
                ownerId: app.environment.project.ownerId,
                target: app.target as TargetRow,
                mayFinish: app.restartPolicy !== "always",
                // The engine lists only what is up, so the copies it should have are
                // named as well: one of three that is down is the one to see.
                containers: async (ports: RuntimePorts) => [
                    ...(await serviceContainers(ports, app)),
                    ...(copiesOf(app, (await currentReleaseRef(app)).name) ?? [])
                ]
            })),
        ...databases
            .filter((db) => !busy.has(db.id))
            .map((db) => ({
                kind: "database" as const,
                id: db.id,
                ownerId: db.environment.project.ownerId,
                target: db.target as TargetRow,
                mayFinish: false,
                containers: async () => [db.containerName]
            }))
    ];
}

/** Read every one of them once. Answers how many went down since the last time. */
export async function watchCrashes(now = new Date()): Promise<number> {
    const [services, open] = await Promise.all([
        watched(),
        prisma.serviceCrash.findMany({ where: { openKey: { not: null } } })
    ]);
    const byTarget = new Map<string, Watched[]>();
    for (const service of services)
        byTarget.set(service.target.id, [...(byTarget.get(service.target.id) ?? []), service]);

    let crashed = 0;
    const seen = new Set<string>();
    const unread = new Set<string>();
    await Promise.all(
        [...byTarget.values()].map(async (group) => {
            let ports: RuntimePorts | null = null;
            try {
                ports = await getPorts(group[0]!.target, group[0]!.ownerId);
                for (const service of group) {
                    const names = await service.containers(ports).catch(() => null);
                    if (!names) {
                        unread.add(service.id);
                        continue;
                    }
                    const prefix = `${service.target.id}:`;
                    // And those it had a minute ago or that a spell is open for: a
                    // compose file of the owner's own names its containers itself.
                    const known = [
                        ...[...readings].flatMap(([key, last]) =>
                            last.serviceId === service.id ? [key] : []
                        ),
                        ...open.flatMap((row) => (row.serviceId === service.id ? [row.openKey!] : []))
                    ].flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length)] : []));
                    for (const name of new Set([...names, ...known])) {
                        const key = `${prefix}${name}`;
                        const there = await ports.containerState?.(name).catch(() => "unsaid");
                        if (there === "gone") continue;
                        seen.add(key);
                        const row = open.find((one) => one.openKey === key) ?? null;
                        if (await look(ports, service, name, key, row, now)) crashed += 1;
                    }
                }
            } catch {
                // The server is out of reach this minute, which is its own alarm.
                for (const service of group) unread.add(service.id);
            } finally {
                await ports?.dispose().catch(() => undefined);
            }
        })
    );

    // A spell whose container is gone - stopped on purpose, or replaced by a release -
    // is over without a word: whoever did that knows.
    const gone = open.filter((row) => !seen.has(row.openKey!) && !unread.has(row.serviceId));
    if (gone.length > 0)
        await prisma.serviceCrash.updateMany({
            where: { id: { in: gone.map((row) => row.id) } },
            data: { openKey: null, endedAt: now }
        });
    await prisma.serviceCrash.deleteMany({
        where: { endedAt: { lt: new Date(now.getTime() - KEPT_MS) } }
    });
    for (const key of readings.keys()) if (!seen.has(key)) readings.delete(key);
    return crashed;
}

type OpenRow = Awaited<ReturnType<typeof prisma.serviceCrash.findMany>>[number];

async function look(
    ports: RuntimePorts,
    service: Watched,
    name: string,
    key: string,
    row: OpenRow | null,
    now: Date
): Promise<boolean> {
    const inspected = await ports.inspect(name).catch(() => null);
    const state = parseContainerState(inspected);
    // Not there, or the server did not say: evidence of nothing.
    if (state.status === "unknown") return false;
    const last = readings.get(key);
    readings.set(key, {
        serviceId: service.id,
        count: state.restartCount,
        down: state.status === "exited" || state.status === "dead"
    });
    const spell: Spell | null = row && {
        state: row.state as CrashState,
        reason: row.reason as CrashReason,
        exitCode: row.exitCode,
        restarts: row.restarts,
        lastCount: row.lastCount
    };
    const verdict = judge(spell, last?.count ?? null, last?.down ?? false, state, now, service.mayFinish);
    if (verdict.kind === "over") {
        await prisma.serviceCrash.update({
            where: { id: row!.id },
            data: { openKey: null, endedAt: now }
        });
        if (row!.notifiedAt) await tell(service, "steady", row!.reason as CrashReason, row!.restarts);
        return false;
    }
    if (verdict.kind !== "crashed") return false;

    const line = await printed(ports, name);
    const found = verdict.spell;
    const saved = await prisma.serviceCrash.upsert({
        where: { openKey: key },
        create: {
            kind: service.kind,
            serviceId: service.id,
            openKey: key,
            ...found,
            line,
            openedAt: now,
            lastAt: now
        },
        update: { ...found, line: line ?? row?.line ?? null, lastAt: now }
    });
    if (!row && service.kind === "application")
        await activity
            .record({
                subjectType: "app",
                subjectId: service.id,
                userId: null,
                action: CRASHED_ACTION,
                toValue: found.reason
            })
            .catch(() => undefined);
    if (found.state !== "restarted" && !saved.notifiedAt) {
        // Marked first: told twice is worse than the seconds it takes to tell.
        await prisma.serviceCrash.update({ where: { id: saved.id }, data: { notifiedAt: now } });
        await tell(service, found.state, found.reason, found.restarts);
    }
    return true;
}

async function printed(ports: RuntimePorts, container: string): Promise<string | null> {
    const splitter = new LineSplitter();
    const lines: string[] = [];
    try {
        await ports.logs(container, (chunk) => void lines.push(...splitter.push(chunk)), {
            tail: TAIL
        });
    } catch {
        return null;
    }
    lines.push(...splitter.flush());
    return explainingLine(lines.map((line) => splitStamp(line).text));
}

/** Tell its owner and whoever follows it. What it printed stays on the screen: it can
 *  hold anything, and an alert travels to places logs do not. */
async function tell(
    service: Watched,
    what: "looping" | "down" | "steady",
    reason: CrashReason,
    restarts: number
): Promise<void> {
    try {
        const about = await describeDeployable(service.kind, service.id);
        if (!about) return;
        const people = new Set([service.ownerId]);
        if (service.kind === "application")
            for (const id of await follow.followers("app", service.id)) people.add(id);
        for (const userId of people) {
            const t = await wordsFor(userId, "notices");
            await notify({
                userId,
                event: what === "steady" ? "service.steady" : "service.crashing",
                title: t(`crashes.${what}Title`, { name: about.label }),
                body:
                    what === "steady"
                        ? t("crashes.steadyBody")
                        : t(`crashes.${what}Body`, {
                              count: restarts,
                              reason: t(`crashes.reasons.${reason}`)
                          }),
                href: about.href,
                shelf: { orgId: about.orgId },
                projectId: about.projectId,
                actionRequired: what !== "steady",
                metadata: { kind: service.kind, serviceId: service.id }
            });
        }
    } catch (error) {
        console.error("polaris: could not say that a service keeps stopping:", error);
    }
}

export interface CrashView {
    readonly state: CrashState;
    readonly reason: CrashReason;
    readonly exitCode: number | null;
    readonly restarts: number;
    /** Null for whoever may not read its logs, too. */
    readonly line: string | null;
    readonly openedAt: string;
    readonly lastAt: string;
}

/** The spell a service is in, the worst of its copies, or null while it is fine. */
export async function crashOf(
    kind: CrashKind,
    serviceId: string,
    readsLogs: boolean
): Promise<CrashView | null> {
    const rows = await prisma.serviceCrash.findMany({
        where: { kind, serviceId, openKey: { not: null } },
        orderBy: { lastAt: "desc" },
        take: 20
    });
    const row = rows.find((one) => one.state !== "restarted") ?? rows[0];
    if (!row) return null;
    return {
        state: row.state as CrashState,
        reason: row.reason as CrashReason,
        exitCode: row.exitCode,
        restarts: row.restarts,
        line: readsLogs ? row.line : null,
        openedAt: row.openedAt.toISOString(),
        lastAt: row.lastAt.toISOString()
    };
}

/** Which of these services keep going down. */
export async function crashingServices(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await prisma.serviceCrash.findMany({
        where: {
            serviceId: { in: [...ids] },
            openKey: { not: null },
            state: { in: ["looping", "down"] }
        },
        select: { serviceId: true }
    });
    return new Set(rows.map((row) => row.serviceId));
}
