/**
 * Whether a session waiting on a usage limit carries on by itself: read, and
 * switched by the person who started it.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { actionRoute } from "@/lib/poll-route";
import { requirePermission } from "@/lib/session";
import { getSession } from "@/lib/agents/session-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(
    z.object({ sessionId: z.string().uuid(), on: z.boolean().optional() }),
    async ({ sessionId, on }) => {
        const user = await requirePermission("agents.manage");
        if (!(await getSession(sessionId, user.id))) return { ok: false as const };
        const mine = { id: sessionId, startedById: user.id };
        if (on !== undefined && !user.viewingAs)
            await prisma.agentSession.updateMany({ where: mine, data: { autoResume: on } });
        const row = await prisma.agentSession.findFirst({
            where: mine,
            select: { autoResume: true, limitWaitUntil: true }
        });
        if (!row) return { ok: false as const };
        return {
            ok: true as const,
            on: row.autoResume,
            waitingUntil: row.limitWaitUntil?.toISOString() ?? null
        };
    }
);
