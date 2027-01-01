"use server";

/** A project's traces, for whoever may read its events. */

import * as traces from "@/lib/telemetry/trace-store";
import { readerWords } from "@/lib/i18n/reader-words";
import { requireProject } from "@/lib/telemetry/project-service";
import { requireTelemetryReader } from "@/lib/telemetry/reader";

async function failed(): Promise<{ error: string }> {
    return { error: (await readerWords("telemetry"))("traces.failed") };
}

export async function tracesPageAction(
    input: unknown
): Promise<{ data?: Awaited<ReturnType<typeof traces.listTraces>>; error?: string }> {
    const parsed = traces.tracesPageSchema.safeParse(input);
    if (!parsed.success) return failed();
    const { actor, lent } = await requireTelemetryReader();
    try {
        await requireProject(actor, parsed.data.projectId, lent);
        return { data: await traces.listTraces(parsed.data) };
    } catch {
        return failed();
    }
}

export async function traceAction(input: unknown): Promise<{ trace?: traces.TraceDetail; error?: string }> {
    const parsed = traces.traceRefSchema.safeParse(input);
    if (!parsed.success) return failed();
    const { actor, lent } = await requireTelemetryReader();
    try {
        await requireProject(actor, parsed.data.projectId, lent);
        const trace = await traces.readTrace(parsed.data.projectId, parsed.data.traceId);
        return trace ? { trace } : { error: (await readerWords("telemetry"))("traces.gone") };
    } catch {
        return failed();
    }
}
