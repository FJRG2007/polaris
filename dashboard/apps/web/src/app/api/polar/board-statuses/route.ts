// The person's own board statuses: GET answers them, POST applies one change.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { wireAnswer } from "@/lib/polar/code-route";
import { boardChangeSchema } from "@/lib/polar/board-statuses";
import { changeOwnBoard, readOwnBoard } from "@/lib/polar/board-statuses-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return wireAnswer(await readOwnBoard(user.id));
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const body = boardChangeSchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return wireAnswer(await changeOwnBoard(user.id, body.data));
}
