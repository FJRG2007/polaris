/**
 * The charts people keep of a project's metrics, and the warnings some of them carry.
 */

import { prisma } from "@polaris/db";
import { queryMetric } from "./metric-store";
import { recipientsFor } from "./alerts";
import { translate } from "@/lib/i18n/translate";
import { notify } from "@/lib/notifications/dispatch";
import { getUserLocale } from "@/lib/i18n/locale-service";
import { MAX_CHARTS, chartQuerySchema, type ChartInput, type ChartView } from "./metric-charts";

const CHART = {
    id: true,
    projectId: true,
    name: true,
    board: true,
    query: true,
    alertWhen: true,
    alertValue: true,
    alertMinutes: true,
    alertingSince: true
} as const;

interface Stored {
    readonly id: string;
    readonly name: string;
    readonly board: string;
    readonly query: unknown;
    readonly alertWhen: string | null;
    readonly alertValue: number | null;
    readonly alertMinutes: number | null;
    readonly alertingSince: Date | null;
}

function viewOf(row: Stored): ChartView {
    return {
        id: row.id,
        name: row.name,
        board: row.board,
        query: chartQuerySchema.parse(row.query),
        alert:
            row.alertWhen && row.alertValue !== null && row.alertMinutes
                ? {
                      when: row.alertWhen === "below" ? "below" : "above",
                      value: row.alertValue,
                      minutes: row.alertMinutes
                  }
                : null,
        alertingSince: row.alertingSince?.toISOString() ?? null
    };
}

export async function listCharts(projectId: string): Promise<ChartView[]> {
    const rows = await prisma.telemetryChart.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
        take: MAX_CHARTS,
        select: CHART
    });
    return rows.map(viewOf);
}

/** Keep a chart, or change one. Null when it is gone, or when the project has no room. */
export async function saveChart(
    projectId: string,
    chartId: string | null,
    chart: ChartInput,
    userId: string
): Promise<ChartView | "gone" | "full"> {
    const data = {
        name: chart.name,
        board: chart.board,
        query: chart.query,
        alertWhen: chart.alert?.when ?? null,
        alertValue: chart.alert?.value ?? null,
        alertMinutes: chart.alert?.minutes ?? null,
        // A changed limit is judged afresh, and says so again if it is past it.
        alertingSince: null
    };
    if (chartId) {
        const { count } = await prisma.telemetryChart.updateMany({ where: { id: chartId, projectId }, data });
        if (count === 0) return "gone";
        return viewOf(await prisma.telemetryChart.findUniqueOrThrow({ where: { id: chartId }, select: CHART }));
    }
    if ((await prisma.telemetryChart.count({ where: { projectId } })) >= MAX_CHARTS) return "full";
    return viewOf(
        await prisma.telemetryChart.create({
            data: { ...data, projectId, createdById: userId },
            select: CHART
        })
    );
}

export async function deleteChart(projectId: string, chartId: string): Promise<void> {
    await prisma.telemetryChart.deleteMany({ where: { id: chartId, projectId } });
}

/** Look at every limit somebody set, once a minute. Said once when it is passed, and again
 *  only after it has come back. */
export async function checkCharts(now: Date = new Date()): Promise<{ checked: number; told: number }> {
    let cursor: string | undefined;
    let checked = 0;
    let told = 0;
    for (;;) {
        const rows = await prisma.telemetryChart.findMany({
            where: { alertWhen: { not: null }, project: { enabled: true } },
            orderBy: { id: "asc" },
            take: 100,
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            select: { ...CHART, project: { select: { orgId: true } } }
        });
        for (const row of rows) {
            checked += 1;
            try {
                if (await checkChart(row, now)) told += 1;
            } catch (error) {
                console.error("polaris: could not check a chart's limit:", error);
            }
        }
        if (rows.length < 100) return { checked, told };
        cursor = rows.at(-1)!.id;
    }
}

async function checkChart(
    row: Stored & { readonly projectId: string; readonly project: { readonly orgId: string | null } },
    now: Date
): Promise<boolean> {
    const { alert, query, name, alertingSince } = viewOf(row);
    if (!alert) return false;
    const to = now.getTime();
    const answer = await queryMetric(row.projectId, query, { from: to - alert.minutes * 60_000, to }, true);
    const past = (answer?.lines ?? []).filter(({ points }) => {
        const value = points[0]?.v;
        return typeof value === "number" && (alert.when === "above" ? value > alert.value : value < alert.value);
    });
    // Nothing measured says nothing either way.
    if (past.length === 0) {
        const heard = answer?.lines.some(({ points }) => points[0]?.v !== null);
        if (alertingSince && heard)
            await prisma.telemetryChart.updateMany({ where: { id: row.id }, data: { alertingSince: null } });
        return false;
    }
    const claimed = await prisma.telemetryChart.updateMany({
        where: { id: row.id, alertingSince: null, alertWhen: alert.when },
        data: { alertingSince: now }
    });
    if (claimed.count === 0) return false;
    const people = await recipientsFor({ projectId: row.projectId, recipients: [], notifyMembers: true });
    const href = `/telemetry/${encodeURIComponent(row.projectId)}/metrics`;
    for (const userId of people)
        try {
            await notify({
                userId,
                event: "telemetry.metricLimit",
                title: translate(
                    await getUserLocale(userId),
                    alert.when === "above" ? "telemetry.notify.metricAbove" : "telemetry.notify.metricBelow",
                    { name, value: alert.value, minutes: alert.minutes }
                ),
                body: [query.metric, ...past.map((line) => line.label).filter(Boolean)].join(" - ").slice(0, 200),
                href,
                dedupKey: null,
                shelf: { orgId: row.project.orgId }
            });
        } catch (error) {
            console.error("polaris: could not send a metric warning:", error);
        }
    return true;
}
