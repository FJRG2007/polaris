/** GitHub's public status page, about Actions only. The address is fixed, and it
 *  is still fetched through the vetted, bounded path. */

import { readStatusFeed, type FeedReading } from "@polaris/core";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";

const STATUS_URL = "https://www.githubstatus.com/api/v2/components.json";
const MAX_BYTES = 256 * 1024;

/** Null when the page cannot be read, which is never taken to mean all is well. */
export async function readGithubStatusFeed(): Promise<FeedReading | null> {
    try {
        const res = await configuredRequest(STATUS_URL, { timeoutMs: 5_000 }, { allowPrivate: false });
        if (!res.ok) return null;
        const bytes = await readCapped(res as unknown as Parameters<typeof readCapped>[0], MAX_BYTES);
        return bytes ? readStatusFeed(JSON.parse(new TextDecoder().decode(bytes))) : null;
    } catch {
        return null;
    }
}
