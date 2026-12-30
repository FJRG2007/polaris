/** What the JSON, badge and widget routes share. Server-only. */

import { mayRead } from "./access";
import { host } from "@polaris/app-host";
import { SLUG_PATTERN } from "../model/schemas";
import { publicStatusPage, type PublicStatusPage } from "./public";

/** Readers poll; this is far above what one does. */
const PER_MINUTE = 120;

/** The page's public view, or the response that says why not. A private page is
 *  not there for anything that cannot walk through its door. */
export async function openView(
    slug: string | undefined
): Promise<PublicStatusPage | Response> {
    if (!slug || !SLUG_PATTERN.test(slug)) return new Response(null, { status: 404 });
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const limit = await host.rateLimitService.rateLimit(`status.public:${ip}`, PER_MINUTE, 60_000);
    if (!limit.ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    if (!(await mayRead(slug))) return new Response(null, { status: 404 });
    return (await publicStatusPage(slug)) ?? new Response(null, { status: 404 });
}

/** Headers for something other sites read. */
export function shared(type: string): Record<string, string> {
    return {
        "content-type": type,
        "cache-control": "public, max-age=60",
        "access-control-allow-origin": "*"
    };
}
