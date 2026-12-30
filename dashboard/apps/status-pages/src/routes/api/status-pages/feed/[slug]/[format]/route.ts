/**
 * `GET /api/status-pages/feed/<slug>/rss|atom`: what a published page says
 * publicly, for a feed reader. Nothing for an unpublished page.
 */

import { host } from "@polaris/app-host";
import { mayRead } from "../../../../../../lib/access";
import { pageFeed } from "../../../../../../lib/feed";
import { statusCatalogs } from "../../../../../../../messages";
import { SLUG_PATTERN } from "../../../../../../model/schemas";
import { renderAtom, renderRss } from "../../../../../../model/feed";

/** Readers poll; this is far above what one does. */
const PER_MINUTE = 120;

export async function GET(
    _request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
    const { slug, format } = (await context.params) as { slug?: string; format?: string };
    if (!slug || !SLUG_PATTERN.test(slug) || (format !== "rss" && format !== "atom")) {
        return new Response(null, { status: 404 });
    }
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const limit = await host.rateLimitService.rateLimit(`status.feed:${ip}`, PER_MINUTE, 60_000);
    if (!limit.ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    if (!(await mayRead(slug))) return new Response(null, { status: 404 });
    const locale = await host.i18nRequest.getLocale();
    const feed = await pageFeed(slug, statusCatalogs.translator(locale, "statusPages"));
    if (!feed) return new Response(null, { status: 404 });
    return new Response(format === "rss" ? renderRss(feed) : renderAtom(feed), {
        headers: {
            "content-type": `application/${format}+xml; charset=utf-8`,
            "cache-control": "public, max-age=60"
        }
    });
}
