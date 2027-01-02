// The title and state of one issue or pull request, for hovering a `#123` in a Code answer.
import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCodeRef } from "@/lib/polar/code";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer } from "@/lib/polar/code-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
    repo: z.string().trim().max(200).regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    number: z.coerce.number().int().min(1).max(999_999)
});

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return codeAnswer(
        () => polarCodeRef(user, parsed.data.repo, parsed.data.number),
        "/api/polar/code/ref"
    );
}
