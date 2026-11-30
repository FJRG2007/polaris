/**
 * `/api/hospitality/pickup`: a takeaway guest's receipt page asking whether
 * the order is ready (GET `?t=<token>`), and asking to be told on the phone
 * (POST, a Web Push subscription) or no longer (DELETE). No sign-in: the
 * receipt token is the only key, and it reaches only that order's pickup
 * state. Limited per address, since anybody can ask.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import { pushSubscriptionInput, receiptTokenInput } from "../../../../model/kitchen-schemas";
import { pickupStatus, subscribePickup, unsubscribePickup } from "../../../../lib/pickup-push";

/** A page open on a phone asks every 15 s; a few phones behind one address fit. */
const READS_PER_MINUTE = 40;
const WRITES_PER_MINUTE = 10;

const subscribeInput = z.object({ token: receiptTokenInput, subscription: pushSubscriptionInput });
const unsubscribeInput = z.object({ token: receiptTokenInput, endpoint: z.string().trim().url().max(2048) });

async function allowed(kind: "read" | "write"): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const per = kind === "read" ? READS_PER_MINUTE : WRITES_PER_MINUTE;
    return (await host.rateLimitService.rateLimit(`hospitality.pickup.${kind}:${ip}`, per, 60_000)).ok;
}

const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
    if (!(await allowed("read"))) return Response.json({ error: "slow" }, { status: 429, headers: { "retry-after": "60" } });
    const token = receiptTokenInput.safeParse(new URL(request.url).searchParams.get("t") ?? "");
    if (!token.success) return Response.json({ error: "gone" }, { status: 404, headers: NO_STORE });
    const status = await pickupStatus(token.data);
    if (!status) return Response.json({ error: "gone" }, { status: 404, headers: NO_STORE });
    return Response.json(status, { headers: NO_STORE });
}

async function body(request: Request): Promise<unknown> {
    try {
        return await request.json();
    } catch {
        return null;
    }
}

export async function POST(request: Request): Promise<Response> {
    if (!(await allowed("write"))) return Response.json({ error: "slow" }, { status: 429, headers: { "retry-after": "60" } });
    const input = subscribeInput.safeParse(await body(request));
    if (!input.success) return Response.json({ error: "invalid" }, { status: 400 });
    const kept = await subscribePickup(input.data.token, input.data.subscription, await host.i18nRequest.getLocale());
    return kept ? Response.json({ ok: true }) : Response.json({ error: "gone" }, { status: 404 });
}

export async function DELETE(request: Request): Promise<Response> {
    if (!(await allowed("write"))) return Response.json({ error: "slow" }, { status: 429, headers: { "retry-after": "60" } });
    const input = unsubscribeInput.safeParse(await body(request));
    if (!input.success) return Response.json({ error: "invalid" }, { status: 400 });
    await unsubscribePickup(input.data.token, input.data.endpoint);
    return Response.json({ ok: true });
}
