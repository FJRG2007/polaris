/**
 * The model picker's per-person order, starred models and "Recent" group. GET
 * answers all three; PUT stores a new order, the starred models or both
 * (`{ order?: string[], favorites?: string[] }`) and answers what is kept.
 */

import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { pickerOrderBodySchema } from "@/lib/polar/picker-order";
import { pickerPrefsFor, savePickerPrefs } from "@/lib/polar/picker-prefs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json(await pickerPrefsFor(user.id));
}

export async function PUT(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const body = pickerOrderBodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return NextResponse.json(await savePickerPrefs(user.id, body.data));
}
