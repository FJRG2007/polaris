/**
 * Where a survey's answers arrive.
 *
 * The same shape as the visit endpoint beside it, and for the same reasons:
 * anonymous traffic from a script on somebody else's page, so the key names the
 * site and grants nothing else, the body is size-bounded and schema-checked, the
 * rate limit is per address, and the answer is always an empty 204. Only a survey
 * that is running keeps anything, and only what it asked.
 */

import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit-service";
import { recordSurveyBeat } from "@/lib/analytics-surveys";
import { isPrivatePath } from "@/lib/analytics-own-tracker";
import { getAnalyticsSiteByKey } from "@/lib/analytics-service";
import { groupVisitPath, parseVisitAgent, surveyBeatSchema, visitIpIgnored } from "@polaris/core";
import { asksNotToTrack, pathGrouping, readTrackerOptions } from "@/lib/analytics-tracker-options";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One person answers ten questions at most; this leaves room for an office. */
const LIMIT = 60;
const WINDOW_MS = 60_000;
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
    const ip =
        request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
        request.headers.get("x-real-ip")?.trim() ||
        "";
    if (!ip) return accepted();
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return accepted();
    if (!(await rateLimit(`analytics-survey:${ip}`, LIMIT, WINDOW_MS)).ok) return accepted();

    let body: unknown;
    try {
        const text = await request.text();
        if (text.length > MAX_BODY_BYTES) return accepted();
        body = JSON.parse(text);
    } catch {
        return accepted();
    }
    const beat = surveyBeatSchema.safeParse(body);
    if (!beat.success) return accepted();

    const site = await getAnalyticsSiteByKey(beat.data.key);
    if (!site || !site.trackerEnabled) return accepted();
    const url = beat.data.type === "answer" ? beat.data.url : "/";
    if (site.scopeType === "polaris" && isPrivatePath(url)) return accepted();
    const options = await readTrackerOptions(site.id);
    if (options.doNotTrack && asksNotToTrack(request.headers)) return accepted();
    if (site.rules.ignoredIps.length && visitIpIgnored(site.rules.ignoredIps, ip)) return accepted();
    const userAgent = request.headers.get("user-agent") ?? "";
    if (parseVisitAgent(userAgent).device === "bot") return accepted();

    const path = groupVisitPath(url.split(/[?#]/)[0] || "/", pathGrouping(options)).slice(0, 512);
    try {
        await recordSurveyBeat(site.id, beat.data, { ip, userAgent, path });
    } catch (error) {
        console.error("polaris: could not keep a survey's answer:", error);
    }
    return accepted();
}
