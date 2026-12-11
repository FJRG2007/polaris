/**
 * One of the signed-in person's Polar memory notes: PATCH changes any of its
 * fields (pinning included), DELETE removes it. Another person's id answers
 * as a note that does not exist.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { deletePolarMemory, updatePolarMemory } from "@/lib/polar/memory";
import { MEMORY_WRITES_PER_MINUTE, patchSchema } from "../schemas";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

type Params = { params: Promise<{ id: string }> };

const NOT_FOUND = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export async function PATCH(request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NOT_FOUND();
    const limited = await rateLimit(`polar-memory:${user.id}`, MEMORY_WRITES_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = patchSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const saved = await updatePolarMemory(user.id, id.data, body.data);
    if (saved === null) return NOT_FOUND();
    if (!saved.ok) {
        return NextResponse.json(
            { error: saved.refusal, field: saved.field ?? null },
            { status: saved.refusal === "name_taken" ? 409 : 400 }
        );
    }
    return NextResponse.json({ memory: saved.memory });
}

export async function DELETE(_request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NOT_FOUND();
    const limited = await rateLimit(`polar-memory:${user.id}`, MEMORY_WRITES_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    return (await deletePolarMemory(user.id, id.data))
        ? NextResponse.json({ ok: true })
        : NOT_FOUND();
}
