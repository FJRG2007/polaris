/**
 * GET /api/admin/polar-usage - what Polar has spent this month on the key this
 * Polaris shares, and who spent it. Admin-only: it names people. Read after
 * the Consumption screen has painted, like the rest of that screen.
 *
 * With `?report=24h|7d|30d|90d`, the gateway's report across every account
 * instead (`usage-insights.ts`): volume per bucket, tokens, success rate,
 * cache hits, per provider, per key and per person. Rate limited per
 * administrator, since each is several grouped reads over the window.
 */

import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { sharedKeySpend } from "@/lib/polar/usage";
import { readerWords } from "@/lib/i18n/reader-words";
import { rateLimit } from "@/lib/rate-limit-service";
import { deploymentUsageReport } from "@/lib/polar/usage-insights";
import { POLAR_USAGE_RANGES, type PolarUsageRange } from "@/lib/polar/usage-report-shape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deployment reports one administrator may read a minute. */
const REPORTS_PER_MINUTE = 20;

export async function GET(request: Request): Promise<Response> {
    const user = await backgroundUser();
    if (!user?.isAdmin) {
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.forbidden") },
            { status: 403 }
        );
    }
    const range = new URL(request.url).searchParams.get("report");
    if (range === null) return NextResponse.json(await sharedKeySpend());
    if (!(POLAR_USAGE_RANGES as readonly string[]).includes(range)) {
        return NextResponse.json({ error: (await readerWords("api"))("errors.invalidRequest") }, { status: 400 });
    }
    const limited = await rateLimit(`polar-usage-report:${user.id}`, REPORTS_PER_MINUTE, 60_000);
    if (!limited.ok) {
        return NextResponse.json(
            { error: (await readerWords("api"))("errors.tooManyRequests") },
            { status: 429, headers: { "retry-after": String(Math.ceil(limited.retryAfterMs / 1000)) } }
        );
    }
    try {
        const report = await deploymentUsageReport(range as PolarUsageRange);
        return NextResponse.json({ report }, { headers: { "cache-control": "private, no-store" } });
    } catch (caught) {
        console.error("polar: the deployment usage report could not be read:", caught instanceof Error ? caught.message : caught);
        return NextResponse.json({ error: (await readerWords("polar"))("gatewayKeys.analytics.failed") }, { status: 500 });
    }
}
