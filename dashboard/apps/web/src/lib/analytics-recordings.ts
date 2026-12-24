/**
 * What a site's recordings and heatmaps do when the site's history is wiped.
 * Recordings are files in storage as well as rows, so wiping the rows alone would
 * leave the files behind.
 */

import { resetHeatmaps } from "@/lib/analytics-heatmap";
import { discardSiteReplays } from "@/lib/analytics-replay";

export async function resetSiteRecordings(siteId: string): Promise<void> {
    await discardSiteReplays([siteId]);
    await resetHeatmaps(siteId);
}
