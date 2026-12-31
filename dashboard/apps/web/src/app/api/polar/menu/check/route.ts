/**
 * POST /api/polar/menu/check - whether every reference of a message can still
 * be read, asked before it leaves the box so a refused one costs nothing typed.
 * The send itself checks again: this answers, it does not authorize.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { mentionsSchema } from "@/lib/polar/menu/mentions";
import { resolveMentions } from "@/lib/polar/menu/resolve";
import { refusalSentence } from "@/lib/polar/menu/refusal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ mentions: mentionsSchema });

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const limited = await rateLimit(`polar-menu-check:${user.id}`, 60, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const resolved = await resolveMentions(user, body.data.mentions);
    return NextResponse.json(
        resolved.ok
            ? { ok: true }
            : { ok: false, message: await refusalSentence(resolved.code, resolved.label) }
    );
}
