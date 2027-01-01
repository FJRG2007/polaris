/**
 * One of the signed-in person's Polar projects: PATCH renames it or rewrites
 * its instructions, DELETE removes the folder (its chats are kept and go back
 * to Recents). Another person's id answers as a project that does not exist.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { dropGrantsFor } from "@/lib/access/grants";
import { deletePolarProject, updatePolarProject } from "@/lib/polar/projects";
import {
    projectInstructionsSchema,
    projectNameSchema,
    projectRepoSchema
} from "@/lib/polar/shared";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();

const patchSchema = z
    .object({
        name: projectNameSchema.optional(),
        instructions: projectInstructionsSchema.optional(),
        repo: projectRepoSchema.optional()
    })
    .strict()
    .refine((value) => Object.values(value).some((field) => field !== undefined));

type Params = { params: Promise<{ id: string }> };

const NOT_FOUND = () => NextResponse.json({ error: "not_found" }, { status: 404 });

export async function PATCH(request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NOT_FOUND();
    const body = patchSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return (await updatePolarProject(user.id, id.data, body.data, await polarShelfOrg(user)))
        ? NextResponse.json({ ok: true })
        : NOT_FOUND();
}

export async function DELETE(_request: Request, { params }: Params): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const id = idSchema.safeParse((await params).id);
    if (!id.success) return NOT_FOUND();
    if (!(await deletePolarProject(user.id, id.data, await polarShelfOrg(user))))
        return NOT_FOUND();
    // Whoever it was shared with stops finding it.
    await dropGrantsFor("polar.project", id.data);
    return NextResponse.json({ ok: true });
}
