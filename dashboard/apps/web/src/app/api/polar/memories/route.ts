/**
 * The signed-in person's Polar memory notes: GET lists them with whether
 * memory is on and the projects a note can be kept to, POST adds one by hand
 * (a name already saved in that scope is refused, never overwritten), DELETE
 * clears them all. A field that looks like a secret is refused (`memory.ts`).
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import {
    clearPolarMemories,
    listPolarMemories,
    memoryProjects,
    polarMemoryEnabled,
    savePolarMemory
} from "@/lib/polar/memory";
import { createSchema, MEMORY_WRITES_PER_MINUTE } from "./schemas";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const [enabled, memories, projects] = await Promise.all([
        polarMemoryEnabled(user.id),
        listPolarMemories(user.id),
        memoryProjects(user.id)
    ]);
    return NextResponse.json({ enabled, memories, projects });
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-memory:${user.id}`, MEMORY_WRITES_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const body = createSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const saved = await savePolarMemory(user.id, body.data, { source: "manual", onConflict: "refuse" });
    if (!saved.ok) {
        return NextResponse.json(
            { error: saved.refusal, field: saved.field ?? null },
            { status: saved.refusal === "name_taken" ? 409 : 400 }
        );
    }
    return NextResponse.json({ memory: saved.memory });
}

export async function DELETE(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-memory:${user.id}`, MEMORY_WRITES_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    await clearPolarMemories(user.id);
    return NextResponse.json({ ok: true });
}
