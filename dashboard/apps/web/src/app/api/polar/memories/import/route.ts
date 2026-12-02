/**
 * Reads a memory export back in for the signed-in person, merged by name: a
 * note already saved in the same scope is updated, the rest are added while
 * there is room. Every note passes the same checks a save does - a secret in
 * any field is refused - and the answer says how many were added, updated,
 * skipped and refused.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import { readCappedBody } from "@/lib/request-body";
import { importPolarMemories } from "@/lib/polar/memory";
import { MEMORY_IMPORT_MAX_BYTES, parseMemoryImport } from "@/lib/polar/memory-notes";

export const dynamic = "force-dynamic";

/** Imports per person per minute: each may write hundreds of notes. */
const IMPORTS_PER_MINUTE = 5;

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const limited = await rateLimit(`polar-memory-import:${user.id}`, IMPORTS_PER_MINUTE, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MEMORY_IMPORT_MAX_BYTES) return NextResponse.json({ error: "large" }, { status: 413 });
    // Read no further than the cap: the declared length is only the sender's claim.
    const bytes = await readCappedBody(request, MEMORY_IMPORT_MAX_BYTES).catch(() => undefined);
    if (bytes === null) return NextResponse.json({ error: "large" }, { status: 413 });
    if (bytes === undefined) return NextResponse.json({ error: "json" }, { status: 400 });
    const text = new TextDecoder().decode(bytes);
    const parsed = parseMemoryImport(text);
    if ("problem" in parsed) return NextResponse.json({ error: parsed.problem }, { status: 400 });
    const summary = await importPolarMemories(user.id, parsed.candidates, parsed.refused);
    return NextResponse.json(summary);
}
