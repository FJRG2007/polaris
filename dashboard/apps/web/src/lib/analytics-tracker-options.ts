/**
 * The tracker's switches set for a site in Polaris rather than on its tag, so a
 * tag carrying only its key is enough (one-tag setup).
 *
 * The client-side switches (outbound links, downloads, forms, hash routing,
 * vitals) are served to the script by `GET /api/analytics/collect?key=`; an
 * attribute on the tag still wins. The two privacy switches are enforced here on
 * the server instead, so they hold from the very first beat and whatever the tag
 * says: leaving out the query string, and not counting a browser that sends
 * Do Not Track or Global Privacy Control.
 *
 * The visitor id (`visitorId`) is on for every site that has not said otherwise,
 * so the default is in code and a site stored before the switch existed has it.
 * `consentRequired` holds that id back in the browser until the page grants
 * consent; `storeIp` keeps the whole address instead of its network; and
 * `deviceDetail` asks the browser for the model and the exact system version.
 * Heatmaps and session replay are two more switches, both off until a site turns
 * them on. They load their own scripts (public/analytics-heatmap.js and
 * analytics-replay.js) only when the site's answer says so, and the server checks
 * the same switch again before it stores anything.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";

export const trackerOptionsSchema = z
    .object({
        outbound: z.boolean().default(false),
        downloads: z.boolean().default(false),
        forms: z.boolean().default(false),
        hash: z.boolean().default(false),
        vitals: z.boolean().default(false),
        excludeSearch: z.boolean().default(false),
        /** Fold the ids in a path (/tasks/t/<id>) into one page. On unless a site turns it off. */
        groupIds: z.boolean().default(true),
        /** The site's own id patterns: a path prefix where `*` is one segment to fold. */
        idPatterns: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
        doNotTrack: z.boolean().default(false),
        visitorId: z.boolean().default(true),
        consentRequired: z.boolean().default(false),
        storeIp: z.boolean().default(false),
        deviceDetail: z.boolean().default(false),
        /**
         * Look up the city and region of a visit's network address with the shared IP
         * geolocation, which asks outside providers. Null is "not chosen": on for Polaris's
         * own and its apps' sites, off for a site somebody else owns (see `placeLookupOn`).
         */
        placeLookup: z.boolean().nullable().default(null),
        heatmaps: z.boolean().default(false),
        /** Pages heatmaps are collected on, `*` as a trailing prefix; empty is every page. */
        heatmapPaths: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
        /** Sampled pointer positions, on top of clicks and scroll depth. */
        heatmapMoves: z.boolean().default(false),
        replay: z.boolean().default(false),
        /** Replace every text with placeholders, not only form fields. */
        replayMaskText: z.boolean().default(false),
        /** Share of visits recorded, in percent. */
        replaySample: z.number().int().min(1).max(100).default(100),
        /** How long recordings are kept. */
        replayRetentionDays: z.number().int().min(1).max(365).default(30),
        /** The most recordings may hold for this site; the oldest go first. */
        replayCapMb: z.number().int().min(50).max(102_400).default(2048)
    })
    .strict();
export type TrackerOptions = z.infer<typeof trackerOptionsSchema>;
export const TRACKER_OPTIONS = [
    "outbound",
    "downloads",
    "forms",
    "hash",
    "vitals",
    "excludeSearch",
    "doNotTrack",
    "visitorId",
    "consentRequired",
    "storeIp",
    "deviceDetail"
] as const;

const NONE: TrackerOptions = trackerOptionsSchema.parse({});

/** A stored value read whole: anything unreadable is every switch off. */
export function parseTrackerOptions(raw: string | null | undefined): TrackerOptions {
    try {
        const parsed = trackerOptionsSchema.safeParse(JSON.parse(raw ?? "{}"));
        return parsed.success ? parsed.data : NONE;
    } catch {
        return NONE;
    }
}

/** What the script is told: only the switches that are on, as the tag's attribute names. */
export function scriptOptions(options: TrackerOptions): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (options.outbound) out["data-outbound"] = true;
    if (options.downloads) out["data-downloads"] = true;
    if (options.forms) out["data-forms"] = true;
    if (options.hash) out["data-hash"] = true;
    if (options.vitals) out["data-vitals"] = true;
    if (options.visitorId) out["data-visitor-id"] = true;
    if (options.consentRequired) out["data-consent-required"] = true;
    if (options.deviceDetail) out["data-device-detail"] = true;
    if (options.heatmaps) {
        out["data-heatmaps"] = true;
        if (options.heatmapPaths.length) out["data-heatmap-paths"] = options.heatmapPaths;
        if (options.heatmapMoves) out["data-heatmap-moves"] = true;
    }
    if (options.replay) {
        out["data-replay"] = true;
        out["data-replay-sample"] = options.replaySample;
        if (options.replayMaskText) out["data-replay-mask-text"] = true;
    }
    return out;
}

/** Whether the request comes from a browser that asked not to be tracked. */
export function asksNotToTrack(headers: Headers): boolean {
    return headers.get("dnt") === "1" || headers.get("sec-gpc") === "1";
}

/** Whether a site has its visits' city and region looked up. */
export function placeLookupOn(options: TrackerOptions, scopeType: string): boolean {
    return options.placeLookup ?? scopeType !== "external";
}

/** The folding rules of a site, as `groupVisitPath` takes them. */
export function pathGrouping(options: TrackerOptions): { collapse: boolean; patterns: string[] } {
    return { collapse: options.groupIds, patterns: options.idPatterns };
}

/** A page address without its query string, keeping a hash route. */
export function withoutSearch(url: string): string {
    const hash = url.indexOf("#");
    const path = hash === -1 ? url : url.slice(0, hash);
    const query = path.indexOf("?");
    return query === -1 ? url : path.slice(0, query) + (hash === -1 ? "" : url.slice(hash));
}

/** Read on every beat, so held briefly per site. */
const cache = new Map<string, { at: number; options: TrackerOptions }>();
const TTL_MS = 30_000;

export async function readTrackerOptions(siteId: string): Promise<TrackerOptions> {
    const cached = cache.get(siteId);
    if (cached && Date.now() - cached.at < TTL_MS) return cached.options;
    const site = await prisma.analyticsSite.findUnique({
        where: { id: siteId },
        select: { trackerOptions: true }
    });
    const options = parseTrackerOptions(site?.trackerOptions);
    if (cache.size > 5000) cache.clear();
    cache.set(siteId, { at: Date.now(), options });
    return options;
}

export async function writeTrackerOptions(siteId: string, options: TrackerOptions): Promise<void> {
    await prisma.analyticsSite.update({
        where: { id: siteId },
        data: { trackerOptions: JSON.stringify(options) }
    });
    cache.set(siteId, { at: Date.now(), options });
}

/** Turns one recording switch on from the stored row rather than the cache, holding the
 *  row until written so a save elsewhere is never overwritten; false when it was on already. */
export async function switchTrackerOn(
    siteId: string,
    key: "heatmaps" | "replay"
): Promise<boolean> {
    const { options, changed } = await prisma.$transaction(async (tx) => {
        if (loadEnv().POLARIS_DB_PROVIDER === "postgresql") {
            await tx.$queryRaw`SELECT "id" FROM "AnalyticsSite" WHERE "id" = ${siteId}::uuid FOR UPDATE`;
        }
        const site = await tx.analyticsSite.findUnique({
            where: { id: siteId },
            select: { trackerOptions: true }
        });
        const stored = parseTrackerOptions(site?.trackerOptions);
        if (!site || stored[key]) return { options: stored, changed: false };
        const next = { ...stored, [key]: true };
        await tx.analyticsSite.update({
            where: { id: siteId },
            data: { trackerOptions: JSON.stringify(next) }
        });
        return { options: next, changed: true };
    });
    cache.set(siteId, { at: Date.now(), options });
    return changed;
}
