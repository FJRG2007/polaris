/**
 * Reading the edge log for one protected site. The folding is pure (`site-traffic.ts`);
 * this is the bounded tail read around it, shared with every other reader of the log.
 */

import { countryOf } from "@/lib/ip-location";
import { parseHttpLogs } from "@polaris/deploy";
import { summarizeSiteTraffic, type SiteTraffic } from "./site-traffic";
import { EDGE_LOG_WINDOW_BYTES, readEdgeLogTail } from "@/lib/edge-access-log";

/** The windows the screen offers, in hours. The log reaches only as far back as it
 *  has been kept, and the screen says so. */
export const SITE_TRAFFIC_WINDOWS = [1, 24, 168] as const;

export async function siteTraffic(
    siteId: string,
    hours: number = 24,
    now: number = Date.now()
): Promise<SiteTraffic> {
    const entries = parseHttpLogs(await readEdgeLogTail(EDGE_LOG_WINDOW_BYTES));
    return summarizeSiteTraffic(entries, siteId, now - hours * 3600 * 1000, now, countryOf);
}
