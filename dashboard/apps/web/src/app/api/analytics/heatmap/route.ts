/**
 * Where a page's heatmap counts arrive.
 *
 * The same shape as the visit endpoint beside it, and for the same reasons: anonymous
 * traffic from a script on somebody else's page, so the key names the site and grants
 * nothing else, the body is size-bounded and schema-checked, the rate limit is per
 * address, and the answer is always an empty 204 that says nothing about whether a
 * key was real. A site that has not switched heatmaps on stores nothing.
 */

import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit-service";
import { recordRejection } from "@/lib/analytics-rejections";
import { isPrivatePath } from "@/lib/analytics-own-tracker";
import { getAnalyticsSiteByKey } from "@/lib/analytics-service";
import { heatmapBeatSchema, recordHeatmap } from "@/lib/analytics-heatmap";
import { asksNotToTrack, readTrackerOptions } from "@/lib/analytics-tracker-options";
import { parseVisitAgent, visitIpIgnored } from "@polaris/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A page view is one beat; a busy visitor on a single page view per few seconds is far below this. */
const LIMIT = 60;
const WINDOW_MS = 60_000;
/** A beat is at most a few thousand numbers. */
const MAX_BODY_BYTES = 64 * 1024;

const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400"
};

const accepted = () => new NextResponse(null, { status: 204, headers: CORS });

export function OPTIONS(): NextResponse {
    return accepted();
}

export async function POST(request: Request): Promise<NextResponse> {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim() || "";
    if (!ip) return accepted();
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return accepted();
    if (!(await rateLimit(`analytics-heatmap:${ip}`, LIMIT, WINDOW_MS)).ok) return accepted();

    let body: unknown;
    try {
        const text = await request.text();
        if (text.length > MAX_BODY_BYTES) return accepted();
        body = JSON.parse(text);
    } catch {
        return accepted();
    }
    const parsed = heatmapBeatSchema.safeParse(body);
    if (!parsed.success) return accepted();

    const site = await getAnalyticsSiteByKey(parsed.data.key);
    if (!site || !site.trackerEnabled) return accepted();
    // Polaris' own sensitive screens (Vault, chat, sign-in, account...) are never collected,
    // whatever the script sent.
    if (site.scopeType === "polaris" && isPrivatePath(parsed.data.url)) return accepted();
    const options = await readTrackerOptions(site.id);
    if (!options.heatmaps) return accepted();
    if (options.doNotTrack && asksNotToTrack(request.headers)) {
        recordRejection(site.id, "dnt");
        return accepted();
    }
    if (site.rules.ignoredIps.length && visitIpIgnored(site.rules.ignoredIps, ip)) return accepted();
    if (parseVisitAgent(request.headers.get("user-agent")).device === "bot") return accepted();

    try {
        await recordHeatmap(site, options, parsed.data, Date.now());
    } catch (error) {
        console.error("polaris: could not record a heatmap:", error);
    }
    return accepted();
}
