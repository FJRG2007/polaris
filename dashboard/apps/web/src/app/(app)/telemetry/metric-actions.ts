"use server";

/** A project's metrics and the charts kept of them: read by whoever may read its events,
 *  changed by whoever may change it. */

import { z } from "zod";
import * as kept from "@/lib/telemetry/chart-store";
import * as store from "@/lib/telemetry/metric-store";
import * as charts from "@/lib/telemetry/metric-charts";
import { readerWords } from "@/lib/i18n/reader-words";
import type { NamespaceKey } from "@/lib/i18n/types";
import { requireProject } from "@/lib/telemetry/project-service";
import { requireEditable, requireTelemetryReader } from "@/lib/telemetry/reader";

async function failed(
    key: NamespaceKey<"telemetry"> = "metrics.failed"
): Promise<{ error: string }> {
    return { error: (await readerWords("telemetry"))(key) };
}

async function mayRead(projectId: string): Promise<void> {
    const { actor, lent } = await requireTelemetryReader();
    await requireProject(actor, projectId, lent);
}

export async function metricsPageAction(
    input: unknown
): Promise<{ data?: Awaited<ReturnType<typeof store.listMetrics>>; error?: string }> {
    const parsed = store.metricsPageSchema.safeParse(input);
    if (!parsed.success) return failed();
    try {
        await mayRead(parsed.data.projectId);
        return { data: await store.listMetrics(parsed.data) };
    } catch {
        return failed();
    }
}

const metricSchema = z.object({ projectId: z.string().uuid(), name: z.string().min(1).max(200) });

export async function metricAction(
    input: unknown
): Promise<{ data?: store.MetricDetail; error?: string }> {
    const parsed = metricSchema.safeParse(input);
    if (!parsed.success) return failed();
    try {
        await mayRead(parsed.data.projectId);
        const data = await store.readMetric(parsed.data.projectId, parsed.data.name);
        return data ? { data } : failed("metrics.gone");
    } catch {
        return failed();
    }
}

export async function metricChartAction(
    input: unknown
): Promise<{ data?: store.MetricAnswer; error?: string }> {
    const parsed = charts.chartReadSchema.safeParse(input);
    if (!parsed.success) return failed();
    const { projectId, query, range } = parsed.data;
    try {
        await mayRead(projectId);
        const to = Date.now();
        const data = await store.queryMetric(projectId, query, { from: to - charts.CHART_RANGES[range], to });
        return data ? { data } : failed("metrics.gone");
    } catch (caught) {
        console.error("polaris: could not read a metric's chart:", caught);
        return failed();
    }
}

export async function chartsAction(
    input: unknown
): Promise<{ data?: charts.ChartView[]; error?: string }> {
    const parsed = z.object({ projectId: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return failed();
    try {
        await mayRead(parsed.data.projectId);
        return { data: await kept.listCharts(parsed.data.projectId) };
    } catch {
        return failed();
    }
}

export async function saveChartAction(
    input: unknown
): Promise<{ chart?: charts.ChartView; error?: string }> {
    const parsed = charts.saveChartSchema.safeParse(input);
    if (!parsed.success) return failed("metrics.saveFailed");
    const { projectId, chartId, chart } = parsed.data;
    const { actor, editable, manages } = await requireTelemetryReader();
    try {
        await requireEditable(actor, projectId, editable, manages);
        const saved = await kept.saveChart(projectId, chartId, chart, actor.id);
        if (saved === "full") return failed("metrics.full");
        return saved === "gone" ? failed("metrics.chartGone") : { chart: saved };
    } catch {
        return failed("metrics.saveFailed");
    }
}

export async function deleteChartAction(input: unknown): Promise<{ error?: string }> {
    const parsed = charts.chartRefSchema.safeParse(input);
    if (!parsed.success) return failed("metrics.saveFailed");
    const { actor, editable, manages } = await requireTelemetryReader();
    try {
        await requireEditable(actor, parsed.data.projectId, editable, manages);
        await kept.deleteChart(parsed.data.projectId, parsed.data.chartId);
        return {};
    } catch {
        return failed("metrics.saveFailed");
    }
}
