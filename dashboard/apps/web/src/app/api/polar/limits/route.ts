/** What is left of the company limits holding the caller, and asking for more. */

import { z } from "zod";
import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit-service";
import { polarCaller } from "@/lib/polar/access";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import { limitStates } from "@/lib/polar/company/limits";
import { requestMore } from "@/lib/polar/company/requests";

const bodySchema = z.object({ limitId: z.string().uuid() });

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const states = await limitStates(user.id);
    return NextResponse.json(
        {
            limits: states.map(({ id, provider, model, metric, period, amount, used, unpriced }) => ({
                id,
                provider: provider && modelProviderName(provider),
                model,
                metric,
                period,
                amount,
                used,
                unpriced
            }))
        },
        { headers: { "Cache-Control": "no-store" } }
    );
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-limit-request:${user.id}`, 10, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const asked = await requestMore(user.id, body.data.limitId);
    return NextResponse.json({ ok: asked }, { status: asked ? 200 : 404 });
}
