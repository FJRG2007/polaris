/** Reads what a live release is compared by: its requests, its use of the machine and
 *  the errors first seen since. See `impact.ts` for the comparison itself. */

import { prisma } from "@polaris/db";
import * as impact from "./impact";
import { applicationRequests } from "@/lib/deploy-service";

export interface DeployImpact {
    /** False until the release has been live long enough to tell. */
    readonly ready: boolean;
    readonly minutes: number;
    readonly before: impact.ImpactSide | null;
    readonly after: impact.ImpactSide | null;
    readonly concerns: readonly impact.ImpactConcern[];
    /** Errors Telemetry had never seen, in the whole project. Null when nothing reports. */
    readonly newErrors: number | null;
}

/** Null for anything but a release that is serving. The caller has checked access. */
export async function deployImpact(
    deploymentId: string,
    ownerId: string,
    now = Date.now()
): Promise<DeployImpact | null> {
    const release = await prisma.deployment.findFirst({
        where: { id: deploymentId, deployableType: "application", status: "running", target: { ownerId } },
        select: { deployableId: true, startedAt: true, createdAt: true, finishedAt: true }
    });
    if (!release?.finishedAt) return null;
    const next = await prisma.deployment.findFirst({
        where: {
            deployableType: "application",
            deployableId: release.deployableId,
            status: "running",
            finishedAt: { gt: release.finishedAt }
        },
        orderBy: { finishedAt: "asc" },
        select: { finishedAt: true }
    });
    const windows = impact.impactWindows(
        {
            startedAt: (release.startedAt ?? release.createdAt).getTime(),
            liveAt: release.finishedAt.getTime(),
            replacedAt: next?.finishedAt?.getTime() ?? null
        },
        now
    );
    if (!windows)
        return { ready: false, minutes: 0, before: null, after: null, concerns: [], newErrors: null };

    const [entries, samples, newErrors] = await Promise.all([
        applicationRequests(release.deployableId, ownerId).catch(() => []),
        prisma.metricSample.findMany({
            where: {
                subjectType: "app",
                subjectId: release.deployableId,
                ts: { gte: new Date(windows.before.from), lt: new Date(windows.after.to) }
            },
            select: { ts: true, cpuPercent: true, memUsedBytes: true }
        }),
        errorsSince(release.deployableId, windows.after)
    ]);
    const requests = entries.flatMap((entry) => {
        const at = entry.time ? Date.parse(entry.time) : Number.NaN;
        return Number.isFinite(at) ? [{ at, status: entry.status, durationMs: entry.durationMs }] : [];
    });
    const loggedFrom = requests.reduce<number | null>(
        (oldest, request) => (oldest === null || request.at < oldest ? request.at : oldest),
        null
    );
    const readings = samples.map((sample) => ({
        at: sample.ts.getTime(),
        cpuPercent: sample.cpuPercent,
        memoryBytes: sample.memUsedBytes === null ? null : Number(sample.memUsedBytes)
    }));
    const before = impact.impactSide(windows.before, requests, readings, loggedFrom);
    const after = impact.impactSide(windows.after, requests, readings, loggedFrom);
    return {
        ready: true,
        minutes: Math.round((windows.after.to - windows.after.from) / 60_000),
        before,
        after,
        concerns: impact.impactConcerns(before, after),
        newErrors
    };
}

async function errorsSince(applicationId: string, window: impact.ImpactWindow): Promise<number | null> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { environment: { select: { projectId: true } } }
    });
    if (!app) return null;
    const reporting = await prisma.telemetryProject.findMany({
        where: { deployProjectId: app.environment.projectId },
        select: { id: true },
        take: 100
    });
    if (reporting.length === 0) return null;
    return prisma.telemetryIssue.count({
        where: {
            projectId: { in: reporting.map((project) => project.id) },
            firstSeen: { gte: new Date(window.from), lt: new Date(window.to) }
        }
    });
}
