/**
 * GET: the person's sites. POST: a new draft, written by Polar from an answer
 * (`{ source, request }`), or a copy of a shared one (`{ remix: slug }`).
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit-service";
import { writeSite } from "@/lib/polar/sites/writer";
import { siteCreateSchema, siteTitle } from "@/lib/polar/sites/rules";
import { polarAccessFor, polarCaller, polarWriter } from "@/lib/polar/access";
import { createSite, hasRoom, listSites, remixSite } from "@/lib/polar/sites/service";

export const dynamic = "force-dynamic";

const bodySchema = z.union([
    z.object({ remix: z.string().regex(/^[a-z0-9-]{1,64}$/) }),
    siteCreateSchema
]);
const STATUS = {
    not_found: 404,
    not_remixable: 403,
    too_many: 409,
    no_model: 409,
    limit: 409,
    failed: 502
} as const;

function refused(error: keyof typeof STATUS): Response {
    return NextResponse.json({ error }, { status: STATUS[error] });
}

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json(
        { sites: await listSites(user.id) },
        { headers: { "Cache-Control": "no-store" } }
    );
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarWriter();
    if (user instanceof NextResponse) return user;
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const limited = await rateLimit(`polar-site:${user.id}`, 10, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

    if ("remix" in parsed.data) {
        const copy = await remixSite(user.id, parsed.data.remix);
        return "refusal" in copy ? refused(copy.refusal) : NextResponse.json({ id: copy.id });
    }
    if (!(await hasRoom(user.id))) return refused("too_many");
    const written = await writeSite(user.id, await polarAccessFor(user.id), parsed.data);
    if ("refusal" in written) return refused(written.refusal);
    const id = await createSite(user.id, {
        title: siteTitle(written.html),
        html: written.html,
        note: parsed.data.request
    });
    return NextResponse.json({ id });
}
