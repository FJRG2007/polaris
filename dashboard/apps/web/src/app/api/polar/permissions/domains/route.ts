/**
 * POST trusts or blocks a site for the signed-in person's Polar: `example.com`
 * exactly, or `*.example.com` for it and every subdomain. Saving one already
 * there changes its effect.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { saveDomainRule } from "@/lib/polar/permission-store";
import { DOMAIN_EFFECTS, domainPatternSchema } from "@/lib/polar/permission-mode";

export const dynamic = "force-dynamic";

const bodySchema = z
    .object({ pattern: domainPatternSchema, effect: z.enum(DOMAIN_EFFECTS).default("allow") })
    .strict();

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-permissions:${user.id}`, 60, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const saved = await saveDomainRule(user.id, body.data.pattern, body.data.effect);
    if (saved === "invalid") return NextResponse.json({ error: "invalid" }, { status: 400 });
    if (saved === "limit") return NextResponse.json({ error: "limit" }, { status: 409 });
    if (saved === "above_cap") return NextResponse.json({ error: "above_cap" }, { status: 403 });
    return NextResponse.json({ id: saved.id, pattern: saved.pattern, effect: saved.effect });
}
