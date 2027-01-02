/**
 * Whether a session waiting on a usage limit carries on by itself, and whether
 * a long idle one compacts itself: read, and switched by the person who started
 * it.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { actionRoute } from "@/lib/poll-route";
import { requirePermission } from "@/lib/session";
import { getSession } from "@/lib/agents/session-service";
import { COMPACT_COMMANDS } from "@/lib/agents/idle-compact-rule";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = actionRoute(
    z.object({
        sessionId: z.string().uuid(),
        on: z.boolean().optional(),
        compact: z.boolean().optional()
    }),
    async ({ sessionId, on, compact }) => {
        const user = await requirePermission("agents.manage");
        if (!(await getSession(sessionId, user.id))) return { ok: false as const };
        const mine = { id: sessionId, startedById: user.id };
        if (on !== undefined && !user.viewingAs)
            await prisma.agentSession.updateMany({ where: mine, data: { autoResume: on } });
        if (compact !== undefined && !user.viewingAs)
            await prisma.agentSession.updateMany({ where: mine, data: { autoCompact: compact } });
        const row = await prisma.agentSession.findFirst({
            where: mine,
            select: { cli: true, autoResume: true, autoCompact: true, limitWaitUntil: true }
        });
        if (!row) return { ok: false as const };
        return {
            ok: true as const,
            on: row.autoResume,
            // Null where the tool has no command for it.
            compact: COMPACT_COMMANDS[row.cli] ? row.autoCompact : null,
            waitingUntil: row.limitWaitUntil?.toISOString() ?? null
        };
    }
);
