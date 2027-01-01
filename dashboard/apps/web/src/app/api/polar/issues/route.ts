// Issues on the person's code hosts: GET lists them or reads one, POST changes one.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { wireAnswer } from "@/lib/polar/code-route";
import { ForgeError } from "@/lib/forges/request";
import * as provider from "@/lib/polar/issues/provider";
import { issueChangeSchema, issueQuerySchema } from "@/lib/polar/issues/shapes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a host refused, as a code the screen words; anything else is logged. */
function failure(error: unknown): Response {
    const status =
        error instanceof provider.IssueError || error instanceof ForgeError ? error.status : null;
    const code =
        status === 401 || status === 403
            ? "denied"
            : status === 404 || status === 410
              ? "missing"
              : status === 429
                ? "busy"
                : "unreachable";
    if (status === null) console.error("polaris: could not work on issues:", error);
    // i18n-ignore: a code the screen words
    return wireAnswer({ error: code });
}

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    const params = Object.fromEntries(new URL(request.url).searchParams);
    try {
        if (params.sources) return wireAnswer(await provider.issueSources(user.id));
        const query = issueQuerySchema.safeParse(params);
        // i18n-ignore: a status body no screen shows
        if (!query.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
        const { number, source, kind } = query.data;
        const answer = number
            ? await provider.readIssueDetail(user.id, source, number, kind)
            : await provider.listIssues(user.id, query.data);
        // i18n-ignore: a code the screen words
        return wireAnswer(answer ?? { error: "notConnected" });
    } catch (error) {
        return failure(error);
    }
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const body = issueChangeSchema.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    try {
        const done = await provider.changeIssue(user.id, body.data);
        // i18n-ignore: a code the screen words
        return wireAnswer(done ?? { error: "notConnected" });
    } catch (error) {
        return failure(error);
    }
}
