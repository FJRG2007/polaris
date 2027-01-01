/**
 * Merging issues that are one fault, and taking them apart again.
 *
 * A merge keeps one issue and remembers every other one's fingerprint as an
 * alias of it, so later events keep arriving there. Each event carries the
 * fingerprint it arrived with, which is what an unmerge sorts them back by.
 */

import { prisma } from "@polaris/db";

const BATCH = 5000;

function dayOf(at: Date): Date {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/**
 * Fold issues of one project into the one seen most. Returns its id, or null
 * when fewer than two of the named issues are still there.
 */
export async function mergeIssues(
    projectId: string,
    issueIds: readonly string[],
    actorId: string
): Promise<string | null> {
    return prisma.$transaction(
        async (tx) => {
            const found = await tx.telemetryIssue.findMany({
                where: { projectId, id: { in: [...issueIds] } },
                orderBy: [{ timesSeen: "desc" }, { firstSeen: "asc" }]
            });
            const [target, ...sources] = found;
            if (!target || sources.length === 0) return null;

            let seen = 0;
            let firstSeen = target.firstSeen;
            let lastSeen = target.lastSeen;
            for (const source of sources) {
                const own = await tx.telemetryIssueAlias.findMany({
                    where: { issueId: source.id },
                    select: { timesSeen: true }
                });
                await tx.telemetryEvent.updateMany({
                    where: { issueId: source.id, fingerprint: null },
                    data: { fingerprint: source.fingerprint }
                });
                await tx.telemetryEvent.updateMany({ where: { issueId: source.id }, data: { issueId: target.id } });
                // What was already merged into this one stays separately
                // unmergeable, now as part of the target.
                await tx.telemetryIssueAlias.updateMany({ where: { issueId: source.id }, data: { issueId: target.id } });
                const timesSeen = Math.max(
                    0,
                    source.timesSeen - own.reduce((sum, row) => sum + row.timesSeen, 0)
                );
                // It may be there already: an event that arrived during an earlier merge
                // opened this issue again beside its own alias.
                await tx.telemetryIssueAlias.upsert({
                    where: { projectId_fingerprint: { projectId, fingerprint: source.fingerprint } },
                    update: { issueId: target.id, timesSeen: { increment: timesSeen } },
                    create: {
                        projectId,
                        fingerprint: source.fingerprint,
                        issueId: target.id,
                        type: source.type,
                        title: source.title,
                        culprit: source.culprit,
                        level: source.level,
                        firstSeen: source.firstSeen,
                        timesSeen
                    }
                });
                for (const day of await tx.telemetryDay.findMany({ where: { issueId: source.id } })) {
                    await tx.telemetryDay.upsert({
                        where: { issueId_day: { issueId: target.id, day: day.day } },
                        create: { projectId, issueId: target.id, day: day.day, count: day.count },
                        update: { count: { increment: day.count } }
                    });
                }
                await tx.$executeRaw`
                    INSERT INTO "TelemetryIssueUser" ("issueId", "userHash", "at")
                    SELECT ${target.id}::uuid, "userHash", "at" FROM "TelemetryIssueUser" WHERE "issueId" = ${source.id}::uuid
                    ON CONFLICT DO NOTHING`;
                await tx.telemetryActivity.updateMany({ where: { issueId: source.id }, data: { issueId: target.id } });
                await tx.telemetryPerfRoute.updateMany({ where: { issueId: source.id }, data: { issueId: target.id } });
                // A link both already hold stays once; the source's copy goes with it.
                await tx.$executeRaw`
                    UPDATE "TelemetryIssueLink" l SET "issueId" = ${target.id}::uuid
                    WHERE l."issueId" = ${source.id}::uuid AND NOT EXISTS (
                        SELECT 1 FROM "TelemetryIssueLink" held
                        WHERE held."issueId" = ${target.id}::uuid AND held."url" = l."url")`;
                seen += source.timesSeen;
                if (source.firstSeen < firstSeen) firstSeen = source.firstSeen;
                if (source.lastSeen > lastSeen) lastSeen = source.lastSeen;
                await tx.telemetryIssue.delete({ where: { id: source.id } });
            }

            await tx.telemetryIssue.update({
                where: { id: target.id },
                data: {
                    timesSeen: { increment: seen },
                    firstSeen,
                    lastSeen,
                    userCount: await tx.telemetryIssueUser.count({ where: { issueId: target.id } })
                }
            });
            await tx.telemetryActivity.create({
                data: { projectId, issueId: target.id, actorId, kind: "merged", body: String(sources.length) }
            });
            return target.id;
        },
        { timeout: 60_000 }
    );
}

export interface MergedInto {
    readonly fingerprint: string;
    readonly title: string;
    readonly timesSeen: number;
}

export async function listMerged(projectId: string, issueId: string): Promise<MergedInto[]> {
    return prisma.telemetryIssueAlias.findMany({
        where: { projectId, issueId },
        select: { fingerprint: true, title: true, timesSeen: true },
        orderBy: { createdAt: "desc" },
        take: 100
    });
}

/**
 * Give a merged fingerprint its own issue again, with its events, counts and
 * people. Daily counts older than the kept events stay with the issue they were
 * merged into: nothing says which of the two they were. Returns the new issue's id.
 */
export async function unmergeIssue(
    projectId: string,
    issueId: string,
    fingerprint: string,
    actorId: string
): Promise<string | null> {
    return prisma.$transaction(
        async (tx) => {
            const alias = await tx.telemetryIssueAlias.findUnique({
                where: { projectId_fingerprint: { projectId, fingerprint } }
            });
            if (!alias || alias.issueId !== issueId) return null;
            const created = await tx.telemetryIssue.create({
                data: {
                    projectId,
                    fingerprint,
                    type: alias.type,
                    title: alias.title,
                    culprit: alias.culprit,
                    level: alias.level,
                    timesSeen: alias.timesSeen,
                    firstSeen: alias.firstSeen,
                    lastSeen: alias.firstSeen
                }
            });

            const days = new Map<number, number>();
            const users = new Set<string>();
            let lastSeen = alias.firstSeen;
            let cursor: string | undefined;
            for (;;) {
                const events = await tx.telemetryEvent.findMany({
                    where: { issueId, fingerprint },
                    select: { id: true, at: true, userHash: true },
                    orderBy: { id: "asc" },
                    take: BATCH,
                    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
                });
                for (const event of events) {
                    const day = dayOf(event.at).getTime();
                    days.set(day, (days.get(day) ?? 0) + 1);
                    if (event.userHash) users.add(event.userHash);
                    if (event.at > lastSeen) lastSeen = event.at;
                }
                if (events.length < BATCH) break;
                cursor = events[events.length - 1]!.id;
            }
            await tx.telemetryEvent.updateMany({ where: { issueId, fingerprint }, data: { issueId: created.id } });

            for (const [time, count] of days) {
                const day = new Date(time);
                await tx.telemetryDay.create({ data: { projectId, issueId: created.id, day, count } });
                await tx.telemetryDay.updateMany({ where: { issueId, day }, data: { count: { decrement: count } } });
            }
            await tx.telemetryDay.deleteMany({ where: { issueId, count: { lte: 0 } } });
            if (users.size > 0) {
                await tx.telemetryIssueUser.createMany({
                    data: [...users].map((userHash) => ({ issueId: created.id, userHash })),
                    skipDuplicates: true
                });
            }
            await tx.telemetryIssue.update({
                where: { id: created.id },
                data: { lastSeen, userCount: users.size }
            });
            await tx.telemetryIssue.update({
                where: { id: issueId },
                data: { timesSeen: { decrement: alias.timesSeen } }
            });
            await tx.telemetryIssueAlias.delete({ where: { projectId_fingerprint: { projectId, fingerprint } } });
            await tx.telemetryActivity.create({
                data: { projectId, issueId, actorId, kind: "unmerged", body: alias.title.slice(0, 200) }
            });
            return created.id;
        },
        { timeout: 60_000 }
    );
}
