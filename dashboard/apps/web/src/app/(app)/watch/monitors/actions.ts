"use server";

/**
 * Monitor actions. Each validates its input, resolves the caller's access and
 * answers with data or one sentence; the service holds every row to the access.
 */

import { placeFigures, type PlaceFigure } from "@/lib/monitors/remote";
import { monitorResources, type Resource } from "@/lib/monitors/resources";
import { exportMonitors, importMonitors, type ImportedMonitors } from "@/lib/monitors/code-service";
import { MAX_DOCUMENT } from "@/lib/monitors/code";
import { z } from "zod";
import { after } from "next/server";
import * as service from "@/lib/monitors/service";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { runCheckNow } from "@/lib/monitors/runner";
import { checkInput, idInput } from "@/lib/monitors/schemas";
import { monitorHistory, type MonitorHistory } from "@/lib/monitors/history";
import type { MonitorList, MonitorRow, ProbeAnswer } from "@/lib/monitors/views";
import { MonitorRefusal, monitorAccess, type MonitorAccess } from "@/lib/monitors/access";

/** Live tests one account may run a minute: typing is debounced well under it. */
const TESTS_PER_MINUTE = 60;

type Answer<T> = T | { error: string };

async function answer<S extends z.ZodTypeAny, T>(
    schema: S,
    input: unknown,
    work: (access: MonitorAccess, data: z.output<S>) => Promise<T>
): Promise<Answer<T>> {
    const access = await monitorAccess();
    const t = await getTranslations("watch");
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { error: t("monitors.errors.invalid") };
    try {
        return await work(access, parsed.data);
    } catch (caught) {
        if (caught instanceof MonitorRefusal) return { error: t(`monitors.errors.${caught.key}`) };
        console.error("polaris: a monitor action failed:", caught);
        return { error: t("monitors.errors.generic") };
    }
}

const listInput = z
    .object({
        limit: z.number().int().min(1).max(5000).default(100),
        query: z.string().trim().max(120).default(""),
        tag: z.string().trim().max(24).default("")
    })
    .strict();

export async function monitorListAction(input: unknown): Promise<Answer<{ list: MonitorList }>> {
    return answer(listInput, input, async (access, data) => ({
        list: await service.listMonitors(access, data)
    }));
}

export async function monitorDetailAction(
    input: unknown
): Promise<
    Answer<{
        monitor: MonitorRow;
        history: MonitorHistory;
        manager: boolean;
        places: PlaceFigure[];
    }>
> {
    return answer(idInput, input, async (access, data) => ({
        // Refused here when it is not theirs to read, before its history is read.
        monitor: await service.getMonitor(access, data.id),
        history: await monitorHistory(data.id),
        manager: access.manager,
        places: await placeFigures(
            data.id,
            (await service.getMonitor(access, data.id)).locations
        )
    }));
}

const saveInput = z.object({ id: z.string().uuid().nullable() });

export async function exportMonitorsAction(
    input: unknown
): Promise<Answer<{ yaml: string }>> {
    return answer(z.object({}).strict(), input, async (access) => ({
        yaml: await exportMonitors(access)
    }));
}

const documentInput = z.object({ text: z.string().min(1).max(MAX_DOCUMENT) });

export async function importMonitorsAction(
    input: unknown
): Promise<Answer<ImportedMonitors>> {
    return answer(documentInput, input, (access, data) => importMonitors(access, data.text));
}

const resourceInput = z.object({ kind: z.enum(["database", "container", "group", "location"]) }).strict();

export async function monitorResourcesAction(
    input: unknown
): Promise<Answer<{ items: Resource[] }>> {
    return answer(resourceInput, input, async (access, data) => ({
        items: await monitorResources(access, data.kind)
    }));
}

export async function saveMonitorAction(input: unknown): Promise<Answer<{ id: string }>> {
    const id = saveInput.safeParse(input);
    if (!id.success) return { error: (await getTranslations("watch"))("monitors.errors.invalid") };
    return answer(checkInput, input, async (access, data) => {
        const saved = await service.saveMonitor(access, id.data.id, data);
        // The first result, without anybody waiting for it. The claim in the
        // runner keeps the scheduled pass from running it twice.
        if (data.enabled) {
            after(() =>
                runCheckNow(saved.id).catch((caught: Error) =>
                    console.warn(`[monitors] first run of ${saved.id}:`, caught.message)
                )
            );
        }
        return saved;
    });
}

export async function testMonitorAction(input: unknown): Promise<Answer<{ test: ProbeAnswer }>> {
    return answer(checkInput, input, async (access, data) => {
        const limit = await rateLimit(`monitors.test:${access.userId}`, TESTS_PER_MINUTE, 60_000);
        if (!limit.ok) throw new MonitorRefusal("tooMany");
        return { test: await service.testMonitor(access, data) };
    });
}

export async function setMonitorEnabledAction(
    input: unknown
): Promise<Answer<{ done: true }>> {
    return answer(idInput.extend({ enabled: z.boolean() }), input, async (access, data) => {
        await service.setMonitorEnabled(access, data.id, data.enabled);
        return { done: true };
    });
}

export async function deleteMonitorAction(input: unknown): Promise<Answer<{ done: true }>> {
    return answer(idInput, input, async (access, data) => {
        await service.deleteMonitor(access, data.id);
        return { done: true };
    });
}

export async function checkMonitorNowAction(input: unknown): Promise<Answer<{ done: true }>> {
    return answer(idInput, input, async (access, data) => {
        await service.checkMonitorNow(access, data.id);
        return { done: true };
    });
}

const targetsInput = z
    .object({
        query: z.string().trim().max(120).default(""),
        cursor: z.string().max(253).nullable().default(null),
        limit: z.number().int().min(1).max(50).default(50)
    })
    .strict();

/** A page of Polaris's own deployed addresses, in the shape a paged picker reads. */
export async function monitorTargetsAction(
    input: unknown
): Promise<Answer<{ items: service.DeployedTarget[]; next: string | null }>> {
    return answer(targetsInput, input ?? {}, async (access, data) => {
        if (!access.manager) throw new MonitorRefusal("notAllowed");
        return service.deployedTargets(data);
    });
}
