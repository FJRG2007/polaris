/**
 * /api/agents/sessions/:id/shells - the shells a session's terminal keeps.
 * GET says which are running, so a reload takes them up; DELETE ends one.
 * For the same people as the terminal ticket that opens them.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { apiPermission } from "@/lib/api-session";
import * as shells from "@/lib/agents/session-shells";
import { readerWords } from "@/lib/i18n/reader-words";
import { wakeMachine } from "@/lib/agents/machine/pause";
import { runInSession } from "@/lib/agents/session-runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const endSchema = z.object({ shell: z.number().int().min(0).max(shells.SHELL_NUMBER_MAX) });

type Context = { params: Promise<{ id: string }> };

/** The session's id when the reader may open its shells, or the refusal. */
async function reach(context: Context): Promise<string | Response> {
    const user = await apiPermission("agents.manage");
    if (user instanceof Response) return user;
    const id = z.string().uuid().safeParse((await context.params).id);
    const session = id.success
        ? await prisma.agentSession.findFirst({
              where: {
                  id: id.data,
                  place: "local",
                  state: { notIn: ["stopped", "failed"] },
                  OR: [{ repo: { ownerId: user.id } }, { repoId: null, startedById: user.id }]
              },
              select: { id: true }
          })
        : null;
    if (session) return session.id;
    return refused("errors.sessionNotFound", 404);
}

async function refused(key: "errors.sessionNotFound" | "errors.invalidRequest", status: number) {
    return Response.json({ error: (await readerWords("api"))(key) }, { status });
}

export async function GET(_request: Request, context: Context): Promise<Response> {
    const id = await reach(context);
    if (id instanceof Response) return id;
    try {
        await wakeMachine(id);
        const answer = await runInSession(id, shells.listShellsCommand());
        return Response.json(shells.readShells(id, answer.output));
    } catch (error) {
        console.warn("polaris: the session's shells could not be listed:", error);
        return refused("errors.sessionNotFound", 502);
    }
}

export async function DELETE(request: Request, context: Context): Promise<Response> {
    const id = await reach(context);
    if (id instanceof Response) return id;
    const body = endSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return refused("errors.invalidRequest", 400);
    try {
        await runInSession(id, shells.endShellCommand(id, body.data.shell));
        return Response.json({ ok: true });
    } catch (error) {
        console.warn("polaris: a session shell could not be ended:", error);
        return refused("errors.sessionNotFound", 502);
    }
}
