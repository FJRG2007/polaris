/**
 * One always-on agent: GET its page, PATCH its settings, DELETE it, POST an
 * action on it (`lib/polar/always-on/actions.ts`).
 */

import { NextResponse } from "next/server";
import { polarCaller, polarWriter } from "@/lib/polar/access";
import { runAgentAction } from "@/lib/polar/always-on/actions";
import {
    agentChats,
    agentDetail,
    deleteAlwaysOn,
    updateAlwaysOn
} from "@/lib/polar/always-on/service";

export const dynamic = "force-dynamic";

type Segment = { params: Promise<{ id: string }> };

const refused = (error: string) =>
    NextResponse.json(
        { error },
        {
            status:
                error === "not_found"
                    ? 404
                    : error === "forbidden" || error === "view_as"
                      ? 403
                      : 400
        }
    );

export async function GET(request: Request, segment: Segment): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (new URL(request.url).searchParams.get("chats") === "1") {
        const chats = await agentChats(user.id, (await segment.params).id);
        return chats ? NextResponse.json({ chats }) : refused("not_found");
    }
    const detail = await agentDetail(user.id, (await segment.params).id);
    return detail ? NextResponse.json(detail) : refused("not_found");
}

export async function PATCH(request: Request, segment: Segment): Promise<Response> {
    const user = await polarWriter("agents");
    if (user instanceof NextResponse) return user;
    const error = await updateAlwaysOn(
        user.id,
        (await segment.params).id,
        await request.json().catch(() => null)
    );
    return error ? refused(error) : NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, segment: Segment): Promise<Response> {
    const user = await polarWriter("agents");
    if (user instanceof NextResponse) return user;
    const error = await deleteAlwaysOn(user.id, (await segment.params).id);
    return error ? refused(error) : NextResponse.json({ ok: true });
}

export async function POST(request: Request, segment: Segment): Promise<Response> {
    const user = await polarCaller("agents");
    if (user instanceof NextResponse) return user;
    const result = await runAgentAction(
        user.id,
        (await segment.params).id,
        await request.json().catch(() => null),
        Boolean(user.viewingAs)
    );
    if (typeof result.error === "string") return refused(result.error);
    return NextResponse.json(result);
}
