"use server";

/**
 * What the heatmap viewer and the recordings list read and change: the pages with
 * heatmap data, one page's counts, the recordings and the files behind one, turning
 * heatmaps or session replay on from their own empty screen, and deleting a
 * recording. Every call resolves the site against the person asking first, exactly
 * as the rest of Analytics does; turning a switch on and deleting both need `edit`.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { userHasManage } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { requireAnalyticsReader } from "./reader";
import { getTranslations } from "@/lib/i18n/request";
import { HEATMAP_VIEWPORTS } from "@/lib/analytics-heatmap-model";
import { VISIT_RANGE_SPEC, visitRangeSchema } from "@polaris/core";
import { allows, siteAccess, type SiteLevel } from "./site-access";
import { setTrackerEnabled } from "@/lib/analytics-service";
import { readTrackerOptions, switchTrackerOn } from "@/lib/analytics-tracker-options";
import { deleteReplay, listReplays, replayChunks, type ReplayRow } from "@/lib/analytics-replay";
import {
    listHeatmapPages,
    readHeatmap,
    type HeatmapPageRow,
    type HeatmapRead
} from "@/lib/analytics-heatmap";

const scopeSchema = z.object({
    scopeType: z.enum(["application", "polaris", "external"]),
    scopeId: z.string().max(64)
});

async function reach(input: unknown, needed: SiteLevel) {
    const { user } = await requireAnalyticsReader();
    const scope = scopeSchema.safeParse(input);
    const t = await getTranslations("analytics");
    if (!scope.success) return { error: t("errors.notMeasured") } as const;
    const access = await siteAccess(
        user.id,
        await userHasManage(user, "system.manage"),
        scope.data.scopeType,
        scope.data.scopeId
    );
    if (!access) return { error: t("errors.notYoursToSee") } as const;
    if (!allows(access.level, needed)) return { error: t("errors.notYoursToChange") } as const;
    return { access, userId: user.id } as const;
}

export interface RecordingState {
    readonly heatmaps: boolean;
    readonly replay: boolean;
    /** Whether the site accepts the script's beats at all; without it nothing arrives. */
    readonly collecting: boolean;
    /** The address of the site's own pages, for the heatmap preview; null when none is known. */
    readonly origin: string | null;
    readonly canEdit: boolean;
}

/** Whether each feature is on for the site, and where its pages are. */
export async function getRecordingStateAction(
    input: unknown
): Promise<{ error?: string; state?: RecordingState }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const options = await readTrackerOptions(reached.access.site.id);
    const host = reached.access.site.hostnames[0] ?? null;
    return {
        state: {
            heatmaps: options.heatmaps,
            replay: options.replay,
            collecting: reached.access.site.trackerEnabled,
            origin: host ? `https://${host}` : null,
            canEdit: allows(reached.access.level, "edit")
        }
    };
}

const switchSchema = scopeSchema.extend({ feature: z.enum(["heatmaps", "replay"]) });

/** Turns heatmaps or session replay on for the site from the screen that shows it, with
 *  the rest of the site's options untouched. Needs `edit`, the same as Settings. */
export async function turnOnRecordingAction(input: unknown): Promise<{ error?: string }> {
    const parsed = switchSchema.safeParse(input);
    const reached = await reach(
        parsed.success ? { scopeType: parsed.data.scopeType, scopeId: parsed.data.scopeId } : input,
        "edit"
    );
    if ("error" in reached) return reached;
    if (!parsed.success) return { error: (await getTranslations("analytics"))("errors.settings") };
    // A feature that is on while the site refuses the script's beats can never show data.
    if (!reached.access.site.trackerEnabled) await setTrackerEnabled(reached.access.site.id, true);
    if (await switchTrackerOn(reached.access.site.id, parsed.data.feature)) {
        await recordAudit({
            actorId: reached.userId,
            action: "analytics.site.tracker",
            targetType: "analytics",
            targetId: reached.access.site.id
        });
    }
    return {};
}

/** Starts accepting the script's beats for the site, from the screen that says nothing can arrive
 *  without it. Needs `edit`, the same as the switch in Settings. */
export async function turnOnCollectingAction(input: unknown): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    if (!reached.access.site.trackerEnabled) {
        await setTrackerEnabled(reached.access.site.id, true);
        await recordAudit({
            actorId: reached.userId,
            action: "analytics.tracker.enable",
            targetType: "analytics",
            targetId: reached.access.site.id
        });
    }
    return {};
}

export async function listHeatmapPagesAction(
    input: unknown
): Promise<{ error?: string; rows?: HeatmapPageRow[]; next?: string | null }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const cursor = z
        .object({
            cursor: z.string().max(600).nullable().default(null),
            query: z.string().trim().max(200).default("")
        })
        .safeParse(input);
    const page = await listHeatmapPages(
        reached.access.site.id,
        cursor.success ? cursor.data.cursor : null,
        cursor.success ? cursor.data.query : ""
    );
    return { rows: page.rows, next: page.next };
}

const readSchema = z.object({
    path: z.string().min(1).max(300),
    viewport: z.enum(HEATMAP_VIEWPORTS),
    days: z.number().int().min(1).max(90).default(30)
});

export async function readHeatmapAction(
    input: unknown
): Promise<{ error?: string; heatmap?: HeatmapRead | null }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const parsed = readSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("analytics"))("errors.notMeasured") };
    return {
        heatmap: await readHeatmap(
            reached.access.site.id,
            parsed.data.path,
            parsed.data.viewport,
            parsed.data.days
        )
    };
}

const listSchema = z.object({
    range: visitRangeSchema,
    cursor: z.string().max(200).nullable().default(null),
    country: z.string().length(2).optional(),
    device: z.string().max(20).optional(),
    referrer: z.string().max(120).optional(),
    hasEvent: z.boolean().optional(),
    rage: z.boolean().optional(),
    dead: z.boolean().optional()
});

export async function listReplaysAction(
    input: unknown
): Promise<{ error?: string; rows?: ReplayRow[]; next?: string | null }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const parsed = listSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("analytics"))("errors.notMeasured") };
    const { range, cursor, ...filter } = parsed.data;
    const page = await listReplays(
        reached.access.site.id,
        { ...filter, since: new Date(Date.now() - VISIT_RANGE_SPEC[range].ms) },
        cursor
    );
    return { rows: page.rows, next: page.next };
}

export interface ReplayFacets {
    readonly countries: readonly string[];
    readonly devices: readonly string[];
    readonly referrers: readonly string[];
}

/** The values the recordings list can be narrowed to, most recorded first. */
export async function getReplayFacetsAction(
    input: unknown
): Promise<{ error?: string; facets?: ReplayFacets }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const siteId = reached.access.site.id;
    const top = async (by: "country" | "device" | "referrerSource") => {
        const groups = await prisma.analyticsReplay.groupBy({
            by: [by],
            where: { siteId, [by]: { not: null } },
            _count: { _all: true },
            orderBy: { _count: { id: "desc" } },
            take: 30
        });
        return groups
            .map((group) => group[by])
            .filter((value): value is string => typeof value === "string");
    };
    const [countries, devices, referrers] = await Promise.all([
        top("country"),
        top("device"),
        top("referrerSource")
    ]);
    return { facets: { countries, devices, referrers } };
}

export async function getReplayChunksAction(
    input: unknown
): Promise<{ error?: string; chunks?: { seq: number; events: number; bytes: number }[] | null }> {
    const reached = await reach(input, "view");
    if ("error" in reached) return reached;
    const parsed = z.object({ id: z.string().uuid() }).safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("analytics"))("errors.notMeasured") };
    return { chunks: await replayChunks(reached.access.site.id, parsed.data.id) };
}

export async function deleteReplayAction(input: unknown): Promise<{ error?: string }> {
    const reached = await reach(input, "edit");
    if ("error" in reached) return reached;
    const parsed = z.object({ id: z.string().uuid() }).safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("analytics"))("errors.notMeasured") };
    await deleteReplay(reached.access.site.id, parsed.data.id);
    await recordAudit({
        actorId: reached.userId,
        action: "analytics.replay.delete",
        targetType: "analytics",
        targetId: reached.access.site.id
    });
    return {};
}
