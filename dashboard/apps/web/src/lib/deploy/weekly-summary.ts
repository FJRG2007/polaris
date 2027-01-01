/**
 * What a week was like for somebody's services: how many times they were
 * deployed, how many of those failed, and which services stopped or had a
 * scheduled job fail. Sent on Mondays to whoever owns the projects.
 *
 * A week in which nothing was deployed and nothing went wrong is not sent: a
 * summary that says nothing teaches people to ignore the next one.
 */

import { Prisma, prisma } from "@polaris/db";
import { TERMINAL_DEPLOY_STATUSES } from "@/lib/deploy/status";

const DAY_MS = 24 * 3_600_000;
const WEEK_MS = 7 * DAY_MS;
/** From this hour of Monday, UTC: a working morning in Europe, before it in the Americas. */
const SEND_HOUR = 7;
/** Owners told in one pass; the rest are reached by the next, an hour later. */
const BATCH = 500;
/** Services named as the ones with most trouble. */
const NAMED = 3;

/** The start of the Monday this moment belongs to, in UTC. */
export function mondayOf(now: Date): Date {
    const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return new Date(start - ((now.getUTCDay() + 6) % 7) * DAY_MS);
}

const at = (moment: Date): Prisma.Sql =>
    Prisma.sql`${moment.toISOString().replace("Z", "")}::text::timestamp`;

const ENDED = [...TERMINAL_DEPLOY_STATUSES].filter((status) => status !== "cancelled");

interface ServiceWeek {
    readonly ownerId: string;
    readonly name: string;
    readonly deploys: number;
    readonly failed: number;
    readonly before: number;
    readonly crashes: number;
    readonly jobs: number;
}

/** One row for each service something happened to, of these owners only. */
async function servicesOf(owners: readonly string[], monday: Date): Promise<ServiceWeek[]> {
    const from = new Date(monday.getTime() - WEEK_MS);
    const earlier = new Date(from.getTime() - WEEK_MS);
    return prisma.$queryRaw<ServiceWeek[]>`
        SELECT p."ownerId"::text AS "ownerId", a."name" AS "name",
               d."deploys", d."failed", d."before", c."crashes", j."jobs"
        FROM "Application" a
        JOIN "Environment" e ON e."id" = a."environmentId"
        JOIN "Project" p ON p."id" = e."projectId"
        CROSS JOIN LATERAL (
            SELECT count(*) FILTER (WHERE x."createdAt" >= ${at(from)})::int AS "deploys",
                   count(*) FILTER (WHERE x."createdAt" >= ${at(from)} AND x."status" = 'failed')::int AS "failed",
                   count(*) FILTER (WHERE x."createdAt" < ${at(from)})::int AS "before"
            FROM "Deployment" x
            WHERE x."deployableType" = 'application' AND x."deployableId" = a."id"
              AND x."createdAt" >= ${at(earlier)} AND x."createdAt" < ${at(monday)}
              AND x."status" IN (${Prisma.join(ENDED)})
        ) d
        CROSS JOIN LATERAL (
            SELECT count(*)::int AS "crashes" FROM "ServiceCrash" x
            WHERE x."kind" = 'application' AND x."serviceId" = a."id"
              AND x."openedAt" >= ${at(from)} AND x."openedAt" < ${at(monday)}
        ) c
        CROSS JOIN LATERAL (
            SELECT count(*)::int AS "jobs" FROM "ServiceCronRun" x
            JOIN "ServiceCron" k ON k."id" = x."cronId"
            WHERE k."applicationId" = a."id" AND x."status" IN ('failed', 'timed_out')
              AND x."startedAt" >= ${at(from)} AND x."startedAt" < ${at(monday)}
        ) j
        WHERE p."ownerId"::text IN (${Prisma.join([...owners])})
          AND d."deploys" + d."before" + c."crashes" + j."jobs" > 0
    `;
}

export interface OwnerWeek {
    readonly deploys: number;
    readonly failed: number;
    /** Deploys the week before, to compare with. */
    readonly before: number;
    readonly crashes: number;
    readonly jobs: number;
    /** The services with most trouble, worst first. */
    readonly worst: readonly string[];
}

/** One owner's services added up, or null when there is nothing worth saying. */
export function weekOf(services: readonly ServiceWeek[]): OwnerWeek | null {
    const sum = (key: "deploys" | "failed" | "before" | "crashes" | "jobs"): number =>
        services.reduce((total, one) => total + one[key], 0);
    const trouble = (one: ServiceWeek): number => one.failed + one.crashes + one.jobs;
    const week = {
        deploys: sum("deploys"),
        failed: sum("failed"),
        before: sum("before"),
        crashes: sum("crashes"),
        jobs: sum("jobs"),
        worst: services
            .filter((one) => trouble(one) > 0)
            .sort((a, b) => trouble(b) - trouble(a) || a.name.localeCompare(b.name))
            .slice(0, NAMED)
            .map((one) => one.name)
    };
    return week.deploys + week.crashes + week.jobs > 0 ? week : null;
}

/** Take this week's summary for these people, answering who had not been sent it. */
async function claim(owners: readonly string[], monday: Date, now: Date): Promise<string[]> {
    const taken = await prisma.$queryRaw<{ userId: string }[]>`
        INSERT INTO "WeeklySummary" ("userId", "sentAt")
        SELECT id::uuid, ${at(now)} FROM unnest(${[...owners]}::text[]) AS id
        ON CONFLICT ("userId") DO UPDATE SET "sentAt" = EXCLUDED."sentAt"
        WHERE "WeeklySummary"."sentAt" < ${at(monday)}
        RETURNING "userId"::text AS "userId"
    `;
    return taken.map((row) => row.userId);
}

async function send(userId: string, week: OwnerWeek): Promise<void> {
    const [{ notify }, { wordsFor }] = await Promise.all([
        import("@/lib/notifications/dispatch"),
        import("@/lib/notifications/notice-words")
    ]);
    const t = await wordsFor(userId, "notices");
    const lines = [
        week.deploys > 0
            ? t("weekly.deploys", { count: week.deploys, before: week.before })
            : t("weekly.noDeploys"),
        week.failed > 0 ? t("weekly.failed", { count: week.failed }) : null,
        week.crashes > 0 ? t("weekly.crashes", { count: week.crashes }) : null,
        week.jobs > 0 ? t("weekly.jobs", { count: week.jobs }) : null,
        week.worst.length > 0
            ? t("weekly.worst", { names: week.worst.join(", ") })
            : t("weekly.clean")
    ];
    await notify({
        userId,
        event: "deploy.weekly",
        title: t("weekly.title"),
        body: lines.filter((line) => line !== null).join(" "),
        href: "/apps/deploy",
        metadata: { ...week }
    });
}

export async function sendWeeklySummaries(now = new Date()): Promise<{ sent: number }> {
    const monday = mondayOf(now);
    // Only on the Monday itself, from the hour on: an update installed on a
    // Thursday has nothing to catch up with.
    const since = now.getTime() - monday.getTime();
    if (since < SEND_HOUR * 3_600_000 || since >= DAY_MS) return { sent: 0 };
    const owners = await prisma.$queryRaw<{ ownerId: string }[]>`
        SELECT DISTINCT p."ownerId"::text AS "ownerId" FROM "Project" p
        JOIN "User" u ON u."id" = p."ownerId"
        LEFT JOIN "WeeklySummary" w ON w."userId" = p."ownerId"
        WHERE u."bannedAt" IS NULL AND u."disabledAt" IS NULL
          AND (w."sentAt" IS NULL OR w."sentAt" < ${at(monday)})
        LIMIT ${BATCH}
    `;
    if (owners.length === 0) return { sent: 0 };
    const claimed = await claim(
        owners.map((row) => row.ownerId),
        monday,
        now
    );
    if (claimed.length === 0) return { sent: 0 };
    const services = await servicesOf(claimed, monday);
    let sent = 0;
    for (const userId of claimed) {
        const week = weekOf(services.filter((one) => one.ownerId === userId));
        if (!week) continue;
        await send(userId, week).then(
            () => (sent += 1),
            (error: unknown) => console.error("[deploy] a weekly summary was not sent", error)
        );
    }
    return { sent };
}
