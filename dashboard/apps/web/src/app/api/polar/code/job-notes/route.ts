// The person's own instructions for each recurring job of a repository.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { setJobNotes } from "@/lib/polar/job-notes";
import { wireAnswer } from "@/lib/polar/code-route";
import { jobNotesSchema } from "@/lib/polar/job-notes-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const parsed = jobNotesSchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    await setJobNotes(user.id, parsed.data);
    return wireAnswer({ notes: parsed.data });
}
