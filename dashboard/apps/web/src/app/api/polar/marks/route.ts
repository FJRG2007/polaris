/** The person's own unread, snoozed and set aside marks, the same on every device. */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { marksBodySchema } from "@/lib/polar/phone/marks";
import { readMarks, writeMarks } from "@/lib/polar/phone/marks-store";

export const dynamic = "force-dynamic";

/** 200 marks of a few short fields each, with room to spare. */
const MAX_BYTES = 64 * 1024;

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json(
        { marks: await readMarks(user.id) },
        { headers: { "cache-control": "no-store" } }
    );
}

export async function PUT(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const text = await request.text();
    if (text.length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
    let body: unknown = null;
    try {
        body = JSON.parse(text);
    } catch {
        // Not JSON: refused below.
    }
    const parsed = marksBodySchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    await writeMarks(user.id, parsed.data.marks);
    return NextResponse.json({ ok: true });
}
