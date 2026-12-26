/**
 * The house on a TV (lib/tv/house).
 *
 * GET answers `{ available: false }` when this TV's owner has nothing in Places
 * to see, else `{ available: true, devices, routines, more }`. 502 when Places
 * could not be read, so a TV keeps what it last showed rather than an empty
 * house.
 *
 * POST sends one command (`tvHouseCommandSchema`): 200 `{ device }` with the
 * device as it was told to be (null for a routine), 403 when it is not this
 * person's, 409 with the reason when Places refused it, 429 over the budget.
 */

import { tvCaller } from "@/lib/tv/auth";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { tvHouse, tvHouseCommandSchema, tvHouseControl } from "@/lib/tv/house";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/** The longest command body read: one command is well under it. */
const BODY_MAX = 1024;

export const GET = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request, "-house");
    if (caller instanceof Response) return caller;
    try {
        const house = await tvHouse(caller);
        const body = house ? { available: true, ...house } : { available: false };
        return Response.json(body, { headers: NO_STORE });
    } catch (caught) {
        console.error("polaris: a TV could not be shown the house:", caught);
        return new Response(null, { status: 502, headers: NO_STORE });
    }
});

export const POST = withKeyUsage(async (request: Request): Promise<Response> => {
    const caller = await tvCaller(request, "-house-control");
    if (caller instanceof Response) return caller;
    const text = await request.text();
    let body: unknown = null;
    try {
        body = text.length <= BODY_MAX ? JSON.parse(text) : null;
    } catch {
        // Not JSON: refused below like any other shape.
    }
    const command = tvHouseCommandSchema.safeParse(body);
    if (!command.success) return new Response(null, { status: 400, headers: NO_STORE });
    const outcome = await tvHouseControl(caller, command.data);
    if (outcome.ok) return Response.json({ device: outcome.device }, { headers: NO_STORE });
    const status = { missing: 403, throttled: 429, refused: 409 }[outcome.reason];
    return Response.json({ error: outcome.message }, { status, headers: NO_STORE });
});
