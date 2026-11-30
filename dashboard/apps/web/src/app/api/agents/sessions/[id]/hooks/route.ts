/**
 * The person's own hooks for a Code session (`lib/polar/user-hooks`): their
 * account's and the session repository's, read by the native engine with the
 * session's own token when it starts, and run there, in the sandbox.
 *
 * GET answers `{ ok: true, sources: [{ label, hooks }] }`.
 */

import { prisma } from "@polaris/db";
import { hookBearer } from "@/lib/agents/session-hook-ingest";
import { hookSourcesFor } from "@/lib/polar/user-hooks/store";
import { sessionForToken } from "@/lib/agents/session-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(status: number, body: unknown): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
    const { id } = await params;
    const session = await sessionForToken(hookBearer(request));
    if (!session || session.id !== id) return json(401, { ok: false });
    try {
        const row = await prisma.agentSession.findUnique({
            where: { id },
            select: { startedById: true, repoId: true }
        });
        if (!row?.startedById) return json(200, { ok: true, sources: [] });
        const repo = row.repoId
            ? await prisma.agentRepo.findUnique({ where: { id: row.repoId }, select: { repoFullName: true } })
            : null;
        const sources = await hookSourcesFor(row.startedById, { repository: repo?.repoFullName ?? null });
        return json(200, { ok: true, sources: sources.map((source) => ({ label: source.label, hooks: source.config })) });
    } catch (error) {
        console.error(`[agent-session] ${id}: hooks not listed:`, error);
        return json(500, { ok: false });
    }
}
