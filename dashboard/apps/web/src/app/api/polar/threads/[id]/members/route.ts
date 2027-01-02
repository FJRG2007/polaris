/**
 * The agents of a chat with more than one. GET: who is in it and who could be;
 * `?lead=` names the agent of a chat that is not stored yet.
 * PUT: the members beside the one that leads.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { GROUP_MEMBERS_MAX } from "@/lib/polar/agents/group";
import { readGroup, setGroup } from "@/lib/polar/agents/group-service";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const idSchema = z.string().uuid();
const bodySchema = z.object({ members: z.array(idSchema).max(GROUP_MEMBERS_MAX) }).strict();
const NOT_FOUND = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export async function GET(request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller("agents");
    if (user instanceof NextResponse) return user;
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NOT_FOUND();
    const lead = idSchema.safeParse(new URL(request.url).searchParams.get("lead"));
    const group = await readGroup(
        user.id,
        id.data,
        (await polarShelfOrg(user)) ?? undefined,
        lead.success ? lead.data : undefined
    );
    return group ? NextResponse.json(group) : NOT_FOUND();
}

export async function PUT(request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller("agents");
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NOT_FOUND();
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return (await setGroup(user.id, id.data, body.data.members))
        ? NextResponse.json({ ok: true })
        : NOT_FOUND();
}
