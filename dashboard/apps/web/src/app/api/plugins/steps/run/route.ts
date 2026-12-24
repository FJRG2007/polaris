/**
 * POST /api/plugins/steps/run - one Polaris step of a custom action, pressed
 * on a device and sent by Polaris Desktop on the person's own session.
 *
 * The step is checked again here, whatever the desktop kept: its shape, the
 * person's permissions right now, and the action's own checks
 * (`lib/deck/device-steps.ts`). The desktop asked the person before the first
 * run of these steps; this route is what makes sure they still may.
 *
 * A cookie alone does not open it: the body must be JSON, which a form on
 * another site cannot send without a preflight this route never answers, and a
 * request that says it came from another site is refused.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { rateLimit } from "@/lib/rate-limit-service";
import { polarisStepSchema } from "@polaris/core/device-plugins";
import { deviceStepCaller, deviceStepWords, runDeviceStep } from "@/lib/deck/device-steps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Steps one person may run in a minute: a macro pressed a few times over, far short of a loop. */
const DEVICE_STEP_LIMIT = 120;
const WINDOW_MS = 60_000;

const bodySchema = z.object({ step: polarisStepSchema });

/** Not a request another site made with the person's cookie. */
function fromThisApp(request: Request): boolean {
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return false;
    if (request.headers.get("sec-fetch-site") === "cross-site") return false;
    const origin = request.headers.get("origin");
    if (!origin) return true;
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}

export async function POST(request: Request): Promise<Response> {
    if (!fromThisApp(request)) return Response.json({ ok: false, error: "refused" }, { status: 403 });
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (user.viewingAs) return Response.json({ ok: false, error: "refused" }, { status: 403 });

    const caller = await deviceStepCaller(user);
    const words = deviceStepWords(caller);
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return Response.json({ ok: false, message: words("deck.errors.badRequest") }, { status: 400 });

    const throttle = await rateLimit(`device-step:${user.id}`, DEVICE_STEP_LIMIT, WINDOW_MS);
    if (!throttle.ok) {
        return Response.json(
            { ok: false, message: words("deck.errors.throttled") },
            { status: 429, headers: { "retry-after": String(Math.ceil(throttle.retryAfterMs / 1000)) } }
        );
    }

    const result = await runDeviceStep(caller, body.data.step);
    return Response.json(result, { status: result.ok ? 200 : 422, headers: { "cache-control": "no-store" } });
}
