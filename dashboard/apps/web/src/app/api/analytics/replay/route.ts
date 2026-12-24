/**
 * Where a recording's chunks arrive.
 *
 * Anonymous traffic from a script on somebody else's page, so it is held to the same
 * discipline as the visit endpoint: the key names the site and grants nothing else,
 * the size is bounded before the body is read and again once it is unpacked, the
 * rate limit is per address, and the answer is always an empty 204 that says nothing
 * about why a chunk was or was not kept. A site that has not switched replay on
 * stores nothing, and a browser that sends Do Not Track is not recorded when the
 * site asked for that.
 */

import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit-service";
import { recordRejection } from "@/lib/analytics-rejections";
import { getAnalyticsSiteByKey } from "@/lib/analytics-service";
import { isPrivatePath } from "@/lib/analytics-own-tracker";
import { ingestReplayChunk } from "@/lib/analytics-replay";
import { REPLAY_CAPS, replayQuerySchema } from "@/lib/analytics-replay-model";
import { asksNotToTrack, readTrackerOptions } from "@/lib/analytics-tracker-options";
import { visitIpIgnored } from "@polaris/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WINDOW_MS = 60_000;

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
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > REPLAY_CAPS.chunkBytes) return accepted();
    if (!(await rateLimit(`analytics-replay:${ip}`, REPLAY_CAPS.perMinute, WINDOW_MS)).ok) return accepted();

    const query = replayQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return accepted();

    const site = await getAnalyticsSiteByKey(query.data.key);
    if (!site || !site.trackerEnabled) return accepted();
    if (site.scopeType === "polaris" && isPrivatePath(query.data.u)) return accepted();
    const options = await readTrackerOptions(site.id);
    if (!options.replay) return accepted();
    if (options.doNotTrack && asksNotToTrack(request.headers)) {
        recordRejection(site.id, "dnt");
        return accepted();
    }
    if (site.rules.ignoredIps.length && visitIpIgnored(site.rules.ignoredIps, ip)) return accepted();

    // The body is read only now, after everything that can turn it away cheaply, and
    // never past the cap whatever the header said.
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.length > REPLAY_CAPS.chunkBytes) return accepted();

    try {
        await ingestReplayChunk({
            site,
            options,
            query: query.data,
            body,
            ip,
            userAgent: request.headers.get("user-agent"),
            countryHeader: request.headers.get("cf-ipcountry"),
            now: Date.now()
        });
    } catch (error) {
        // A chunk that cannot be kept is a gap in a recording, never an error on somebody's page.
        console.error("polaris: could not keep a session recording chunk:", error);
    }
    return accepted();
}
