/**
 * `/api/hospitality/booking`: a venue's booking page (`/hospitality-link/b/<slug>`)
 * on the guest's phone. POST books a table. No sign-in: the link's slug is the
 * only key, it books at that venue only while the venue takes bookings online.
 * Limited per address and per venue, since anybody can ask; every body is
 * checked before anything is read.
 */

import { host } from "@polaris/app-host";
import { submitBooking } from "../../../../lib/public-booking";
import { bookingRequestInput } from "../../../../model/public-booking";

/** One guest books once or twice; a few retries on a bad connection fit. */
const WRITES_PER_MINUTE = 6;
const WRITES_PER_HOUR = 20;
/** One venue's bookings per minute, from everyone: a flood stops here, a busy evening does not. */
const VENUE_WRITES_PER_MINUTE = 30;
const MAX_BODY = 4 * 1024;

const NO_STORE = { "cache-control": "no-store" };
const slow = () => Response.json({ ok: false, error: "slow" }, { status: 429, headers: { "retry-after": "60", ...NO_STORE } });

async function allowed(key: string, per: number, windowMs: number): Promise<boolean> {
    return (await host.rateLimitService.rateLimit(key, per, windowMs)).ok;
}

async function body(request: Request): Promise<unknown> {
    try {
        const text = await request.text();
        return text.length > MAX_BODY ? null : (JSON.parse(text) as unknown);
    } catch {
        return null;
    }
}

export async function POST(request: Request): Promise<Response> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    if (!(await allowed(`hospitality.booking.write:${ip}`, WRITES_PER_MINUTE, 60_000))) return slow();
    if (!(await allowed(`hospitality.booking.hour:${ip}`, WRITES_PER_HOUR, 3_600_000))) return slow();
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ ok: false, error: "invalid" }, { status: 413, headers: NO_STORE });
    const input = bookingRequestInput.safeParse(await body(request));
    if (!input.success) return Response.json({ ok: false, error: "invalid" }, { status: 400, headers: NO_STORE });
    if (!(await allowed(`hospitality.booking.venue:${input.data.slug}`, VENUE_WRITES_PER_MINUTE, 60_000))) return slow();
    const answer = await submitBooking(input.data);
    if (answer.ok) return Response.json(answer, { headers: NO_STORE });
    return Response.json(answer, { status: answer.error === "gone" ? 404 : answer.error === "invalid" ? 400 : 409, headers: NO_STORE });
}
