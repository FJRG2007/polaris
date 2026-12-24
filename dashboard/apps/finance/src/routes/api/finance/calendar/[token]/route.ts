/**
 * GET /api/finance/calendar/<token>: a shelf's calendar feed (iCalendar), for
 * any calendar to subscribe to. No session - the token is the whole of the
 * right to read it - and rate limited per address, since it is open to
 * anybody. An unknown token, or one whose maker lost access, is a plain 404.
 */

import { host } from "@polaris/app-host";
import { calendarFeed } from "../../../../../lib/calendar";

/** A subscribing calendar asks every few hours; this is generous for that and nothing more. */
const PER_MINUTE = 30;

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }): Promise<Response> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const limit = await host.rateLimitService.rateLimit(`finance.calendar:${ip}`, PER_MINUTE, 60_000);
    if (!limit.ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    const { token } = await context.params;
    try {
        const ics = await calendarFeed(token);
        if (!ics) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
        return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'inline; filename="finance.ics"', "cache-control": "private, max-age=300" } });
    } catch (caught) {
        console.error("polaris: finance could not answer a calendar feed:", caught);
        return new Response(null, { status: 503, headers: { "retry-after": "300" } });
    }
}
