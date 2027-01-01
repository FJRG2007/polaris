/**
 * Writing down what a program said when it broke.
 *
 * One function does the work, and everything that reports - an application's
 * Sentry client posting to the ingest route, and Polaris catching its own
 * exceptions in process - goes through it, so a crash looks the same on the
 * screen whichever way it arrived.
 *
 * Three writes per event and no more: the issue it belongs to, the event itself,
 * and the day's count. This runs on the path of a program that is already having
 * a bad day, and an ingest that is slow is an ingest that is dropped by the
 * client and blamed on the application.
 *
 * A regression is decided here rather than by a person. An issue somebody marked
 * resolved, seen again in a release that is not the one it was resolved in, is
 * open again and says so - that is the one thing a list of resolved issues is
 * for, and leaving it to be noticed is how a fixed bug quietly stops being fixed.
 */

import { pruneAttachments } from "@/lib/telemetry/attachments";
import { pruneSessions } from "@/lib/telemetry/sessions";
import { pruneTallies } from "@/lib/telemetry/inbound";
import { matchFingerprintRule, ownerFor, type FingerprintRule, type OwnershipRule } from "@/lib/telemetry/grouping-rules";
import { createHash } from "node:crypto";
import { prisma } from "@polaris/db";
import { pruneMetrics } from "@/lib/telemetry/metric-store";
import { pruneTraces } from "./trace-store";
import * as core from "@polaris/core";
import { pruneSourceMaps, sweepChunks, symbolicate } from "@/lib/telemetry/source-maps";
import { reopenReason } from "@/lib/telemetry/issue-query";

/** The project an event is being written into, as the caller resolved it. */
export interface IngestProject {
    readonly id: string;
    readonly platform: string | null;
    readonly fingerprintRules?: readonly FingerprintRule[];
    readonly ownershipRules?: readonly OwnershipRule[];
}

/** Midnight UTC of the day an event happened on. One row per issue per day, and
 *  UTC rather than the reader's zone so a count never moves when somebody with a
 *  different clock opens the screen. */
function dayOf(at: Date): Date {
    return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/**
 * Store one event.
 *
 * Never throws. Every caller is either a request that must still answer 200 - a
 * client that gets an error back retries, and a retry storm from a crashing
 * application is how an ingest takes the rest of the dashboard down with it - or
 * an exception handler, where throwing would replace the crash being reported
 * with a crash in the reporting.
 */
export async function captureEvent(project: IngestProject, event: core.CapturedEvent): Promise<void> {
    try {
        const title = core.titleOf(event);
        // A project's own rule replaces what the stack would have said.
        const rule = matchFingerprintRule(project.fingerprintRules ?? [], event);
        const fingerprint = rule ? core.fingerprintOf(event, ["polaris-rule", rule.id]) : event.fingerprint;
        const select = {
            id: true,
            status: true,
            resolvedInRelease: true,
            lastSeen: true,
            timesSeen: true,
            ignoredUntil: true,
            ignoreUntilSeen: true
        } as const;
        let existing = await prisma.telemetryIssue.findUnique({
            where: { projectId_fingerprint: { projectId: project.id, fingerprint } },
            select
        });
        // Only a fingerprint with no issue of its own can have been merged into
        // another, so the second read is paid by a first sighting and by nothing
        // else.
        let merged = false;
        if (!existing) {
            const where = { projectId_fingerprint: { projectId: project.id, fingerprint } };
            const alias = await prisma.telemetryIssueAlias.findUnique({ where, select: { issue: { select } } });
            if (alias) {
                existing = alias.issue;
                merged = true;
                await prisma.telemetryIssueAlias.update({ where, data: { timesSeen: { increment: 1 } } });
            }
        }

        const { issueId, isNew, regressed } = existing
            ? { ...(await touchIssue(existing, event, title, project.id, merged)), isNew: false }
            : { ...(await openIssue(project.id, { ...event, fingerprint }, title)), regressed: false };

        await prisma.telemetryEvent.create({
            data: {
                projectId: project.id,
                issueId,
                eventId: event.eventId,
                level: event.level,
                message: title,
                culprit: event.culprit,
                release: event.release,
                environment: event.environment,
                serverName: event.serverName,
                transaction: event.transaction,
                url: event.url,
                method: event.method,
                userLabel: event.user,
                fingerprint,
                userHash: event.userKey ? userHash(event.userKey) : null,
                // One JSON column rather than five tables. What goes in here is
                // read whole, by one screen, and never queried across - and a
                // schema for it would be a migration every time a client starts
                // sending something new, which is the one thing an ingest for
                // other people's programs cannot afford.
                detail: JSON.stringify({
                    frames: event.frames,
                    breadcrumbs: event.breadcrumbs,
                    tags: event.tags,
                    platform: event.platform,
                    contexts: event.contexts,
                    request: event.request,
                    sdk: event.sdk,
                    ip: event.ip,
                    debugIds: event.debugIds,
                    dist: event.dist
                }),
                at: event.at
            }
        });

        const day = dayOf(event.at);
        await prisma.telemetryDay.upsert({
            where: { issueId_day: { issueId, day } },
            create: { projectId: project.id, issueId, day, count: 1 },
            update: { count: { increment: 1 } }
        });

        await countUser(issueId, event.userKey);

        const owners = project.ownershipRules ?? [];
        if (isNew && owners.length > 0) {
            void giveToOwner(project.id, issueId, title, owners, event).catch((error: unknown) =>
                console.error("polaris: could not assign a telemetry issue:", error)
            );
        }

        // Alert rules run after the event is stored and are not waited on: the
        // client is answered now, and a slow notification never holds it.
        // Loaded on first use, so the notification machinery stays out of the
        // module graph of Polaris' own exception handler.
        const signal = {
            projectId: project.id,
            issueId,
            title,
            isNew,
            regressed,
            level: event.level,
            environment: event.environment
        };
        void import("@/lib/telemetry/alerts")
            .then((alerts) => alerts.evaluateAlerts(signal))
            .catch((error: unknown) => console.error("polaris: could not evaluate telemetry alerts:", error));

        // The first event names the platform, and nothing after it changes it: a
        // project reports from one runtime, and a stray browser event from a
        // server project should not relabel the whole thing.
        if (!project.platform && event.platform) {
            await prisma.telemetryProject
                .updateMany({ where: { id: project.id, platform: null }, data: { platform: event.platform } })
                .catch(() => undefined);
        }
    } catch (error) {
        console.error("polaris: could not store a telemetry event:", error);
    }
}

/** Hand a new issue to whoever owns a file in its stack. Read through the
 *  source maps first: ownership is written against source paths. */
async function giveToOwner(
    projectId: string,
    issueId: string,
    title: string,
    rules: readonly OwnershipRule[],
    event: core.CapturedEvent
): Promise<void> {
    const { frames } = await symbolicate(projectId, {
        ...event,
        dist: event.dist ?? null,
        debugIds: event.debugIds ?? {}
    });
    const userId = ownerFor(rules, { ...event, frames });
    if (!userId) return;
    // Access may have been taken away since the rule was written.
    const [workflow, grants] = await Promise.all([
        import("@/lib/telemetry/workflow-service"),
        import("@/lib/access/grants")
    ]);
    const held = await grants.grantedSubjects(userId, "telemetry.project");
    if (!(await workflow.mayRead(userId, [projectId], new Set(held.keys())))) return;
    const { count } = await prisma.telemetryIssue.updateMany({
        where: { id: issueId, assignedToId: null },
        data: { assignedToId: userId }
    });
    if (count > 0) await workflow.notifyAssigned([{ id: issueId, projectId, title }], userId, "");
}

/** The stored form of a user key: what a person was called never leaves the
 *  event, only that they were somebody. */
export function userHash(key: string): string {
    return createHash("sha256").update(key, "utf8").digest("hex");
}

/**
 * Count the person an event names against its issue, once. The row is the
 * memory of who was already counted, and the counter only moves when the row is
 * new - two events from one person at once insert one row between them.
 */
async function countUser(issueId: string, key: string | null | undefined): Promise<void> {
    if (!key) return;
    const { count } = await prisma.telemetryIssueUser.createMany({
        data: [{ issueId, userHash: userHash(key) }],
        skipDuplicates: true
    });
    if (count > 0) {
        await prisma.telemetryIssue.update({ where: { id: issueId }, data: { userCount: { increment: count } } });
    }
}

async function openIssue(
    projectId: string,
    event: core.CapturedEvent,
    title: string
): Promise<{ issueId: string; isNew: boolean }> {
    const issue = await prisma.telemetryIssue.upsert({
        // Two events of a brand-new fault can arrive at the same instant, which
        // on a crash loop is the normal case rather than the rare one. The loser
        // of that race adopts the row the winner wrote.
        where: { projectId_fingerprint: { projectId, fingerprint: event.fingerprint } },
        create: {
            projectId,
            fingerprint: event.fingerprint,
            type: event.type,
            title,
            culprit: event.culprit,
            level: event.level,
            firstSeen: event.at,
            lastSeen: event.at,
            firstRelease: event.release,
            lastRelease: event.release,
            timesSeen: 1
        },
        update: { timesSeen: { increment: 1 }, lastSeen: event.at },
        select: { id: true, timesSeen: true }
    });
    // The loser of the race above saw the winner's row and counts as seen again.
    return { issueId: issue.id, isNew: issue.timesSeen === 1 };
}

async function touchIssue(
    existing: {
        id: string;
        status: string;
        resolvedInRelease: string | null;
        lastSeen: Date;
        timesSeen?: number;
        ignoredUntil?: Date | null;
        ignoreUntilSeen?: number | null;
    },
    event: core.CapturedEvent,
    title: string,
    projectId: string,
    /** It arrived under a fingerprint merged into this issue, which keeps its
     *  own title. */
    merged = false
): Promise<{ issueId: string; regressed: boolean }> {
    // Seen again after being resolved. In the release it was resolved in it is
    // an event from before the fix shipped and is left alone; in any other, the
    // fix did not hold. Ignored until a time or a count that has now been
    // reached is open again too.
    const reason = reopenReason(
        {
            status: existing.status,
            resolvedInRelease: existing.resolvedInRelease,
            timesSeen: existing.timesSeen ?? 0,
            ignoredUntil: existing.ignoredUntil ?? null,
            ignoreUntilSeen: existing.ignoreUntilSeen ?? null
        },
        event.release,
        new Date()
    );
    const regressed = reason === "regressed";

    await prisma.telemetryIssue.update({
        where: { id: existing.id },
        data: {
            timesSeen: { increment: 1 },
            // Only ever forward: events arrive out of order, and an old one must
            // not drag "last seen" backwards.
            ...(event.at > existing.lastSeen
                ? { lastSeen: event.at, ...(merged ? {} : { title, culprit: event.culprit, level: event.level }) }
                : {}),
            ...(event.release ? { lastRelease: event.release } : {}),
            ...(reason
                ? {
                      status: "unresolved",
                      resolvedAt: null,
                      resolvedInRelease: null,
                      ignoredUntil: null,
                      ignoreUntilSeen: null
                  }
                : {})
        }
    });
    // The log says it opened itself, so the list is not the only place a
    // returning fault shows. Not waited on, and never allowed to fail the event.
    if (reason) {
        void Promise.resolve()
            .then(() =>
                prisma.telemetryActivity.create({
                    data: { projectId, issueId: existing.id, actorId: null, kind: "status", body: reason }
                })
            )
            .catch((error: unknown) => console.error("polaris: could not log a reopened issue:", error));
    }
    return { issueId: existing.id, regressed };
}

/**
 * Delete what a project no longer keeps.
 *
 * The events go and the daily counts stay, which is the whole point of keeping
 * them apart: a chart of a fault over three months is worth having long after
 * the individual stack traces stop being worth the disk. An issue nothing is
 * left of - no events, no counts, never resolved - goes too, so a project that
 * had one bad week does not carry the list forever.
 */
export async function pruneTelemetry(now: Date = new Date()): Promise<number> {
    const projects = await prisma.telemetryProject.findMany({
        select: { id: true, retentionDays: true }
    });
    let removed = 0;
    for (const project of projects) {
        const days = Math.max(1, project.retentionDays);
        const before = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
        const { count } = await prisma.telemetryEvent.deleteMany({
            where: { projectId: project.id, at: { lt: before } }
        });
        removed += count;
        // The slow transactions kept for drill-down go with the events.
        await prisma.telemetryPerfSample.deleteMany({ where: { projectId: project.id, at: { lt: before } } });
        await pruneTraces(project.id, before);
        await pruneSessions(project.id, days, now);
        await pruneAttachments(project.id, days, now);
        await pruneSourceMaps(project.id, days, now).catch((error: unknown) =>
            console.error("polaris: could not prune source maps:", error)
        );
    }
    // A year of counts, which is longer than any project's events and short
    // enough that the table cannot grow without bound.
    const yearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
    await prisma.telemetryDay.deleteMany({ where: { day: { lt: yearAgo } } });
    await pruneTallies(now);
    await pruneMetrics(now).catch((error: unknown) => console.error("polaris: could not prune metrics:", error));
    await sweepChunks(now).catch((error: unknown) => console.error("polaris: could not sweep uploads:", error));
    return removed;
}
