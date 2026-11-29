/**
 * GET /api/polar/threads/[id]/subagents - the subagents a chat started, for
 * its panel and the cards in its transcript, with their live status. None for
 * a chat that is not the caller's.
 *
 * POST { action: "stop" } - stops every subagent of the chat that is running,
 * the counter's "Stop all" under a Large workflow warning. Only the caller's.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { listSubagentRuns, settleInterrupted } from "@/lib/polar/subagents/store";
import { stopThreadSubagents } from "@/lib/polar/subagents/registry";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();
const actionSchema = z.object({ action: z.literal("stop") }).strict();

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    await settleInterrupted(user.id, id.data);
    return NextResponse.json(
        { subagents: await listSubagentRuns(user.id, id.data) },
        { headers: { "cache-control": "no-store" } }
    );
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const id = idSchema.safeParse((await params).id);
    const body = actionSchema.safeParse(await request.json().catch(() => null));
    if (!id.success || !body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    // Owner-scoped in the registry: another person's runs are never touched.
    return NextResponse.json({ stopped: stopThreadSubagents(user.id, id.data) });
}
