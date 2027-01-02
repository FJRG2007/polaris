// What goes in front of the branches the person's sessions work on.
import { z } from "zod";
import { BRANCH_PREFIX } from "@polaris/core";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { wireAnswer } from "@/lib/polar/code-route";
import { setBranchPrefix } from "@/lib/polar/branch-prefix";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z
    .object({ prefix: z.string().trim().refine((value) => value === "" || BRANCH_PREFIX.test(value)) })
    .strict();

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const parsed = body.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    await setBranchPrefix(user.id, parsed.data.prefix);
    return wireAnswer({ prefix: parsed.data.prefix });
}
