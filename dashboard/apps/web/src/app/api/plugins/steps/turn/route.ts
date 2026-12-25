/**
 * POST /api/plugins/steps/turn - a knob on a device set to a Polaris value (a
 * TV's volume, a thermostat), turned or pushed, and sent by Polaris Desktop on
 * the person's own session. Zero ticks only reads the value.
 *
 * Held to the same guards as a custom action's step (`../run`): the person's
 * permissions right now, the device's own checks, and no request another site
 * made with their cookie.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { rateLimit } from "@/lib/rate-limit-service";
import { fromThisApp } from "@/lib/deck/device-request";
import { DIAL_MAX_TICKS, polarisActionIdSchema } from "@polaris/core/device-plugins";
import { deviceStepCaller, deviceStepWords, turnDeviceDial } from "@/lib/deck/device-steps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Turns one person may send in a minute: four knobs spun without pause, gathered four times a second. */
const DIAL_LIMIT = 960;
/** Reads are the screen catching up, a few times a minute for each knob. */
const WINDOW_MS = 60_000;

const bodySchema = z.object({
    action: polarisActionIdSchema,
    options: z
        .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), z.string().max(100))
        .refine((options) => Object.keys(options).length <= 4),
    ticks: z.number().int().min(-DIAL_MAX_TICKS).max(DIAL_MAX_TICKS),
    push: z.boolean().optional()
});

export async function POST(request: Request): Promise<Response> {
    if (!fromThisApp(request)) return Response.json({ ok: false, error: "refused" }, { status: 403 });
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (user.viewingAs) return Response.json({ ok: false, error: "refused" }, { status: 403 });

    const caller = await deviceStepCaller(user);
    const words = deviceStepWords(caller);
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return Response.json({ ok: false, message: words("deck.errors.badRequest") }, { status: 400 });

    const throttle = await rateLimit(`device-dial:${user.id}`, DIAL_LIMIT, WINDOW_MS);
    if (!throttle.ok) {
        return Response.json(
            { ok: false, message: words("deck.errors.throttled") },
            { status: 429, headers: { "retry-after": String(Math.ceil(throttle.retryAfterMs / 1000)) } }
        );
    }

    const result = await turnDeviceDial(caller, body.data);
    return Response.json(result.ok ? { ok: true, ...result.level } : result, {
        status: result.ok ? 200 : 422,
        headers: { "cache-control": "no-store" }
    });
}
