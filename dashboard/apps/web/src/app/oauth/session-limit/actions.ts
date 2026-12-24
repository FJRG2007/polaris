"use server";

/**
 * End one of the account's sessions to make room for this one. Only while the
 * signed-in cap is what holds this session, only a session of the same account,
 * and never this one.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { heldAt } from "@/lib/session-seat-gate";
import { getTranslations } from "@/lib/i18n/request";
import { endSessionsForLimit, SESSION_LIMIT_PATH } from "@/lib/session-limits";

const input = z.object({ sessionId: z.string().uuid() }).strict();

export async function endSessionForSeatAction(raw: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("auth");
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLimit.failed") };
    const gate = await heldAt(SESSION_LIMIT_PATH, false);
    // Already given a seat (another tab ended one): nothing to do here.
    if (!gate.held) return {};
    const { session } = gate;
    if (parsed.data.sessionId === session.sessionId) return { error: t("sessionLimit.failed") };
    const target = await prisma.sessionState.findFirst({
        where: { sessionId: parsed.data.sessionId, userId: session.id },
        select: { sessionId: true }
    });
    if (!target) return { error: t("sessionLimit.gone") };
    await endSessionsForLimit(session.id, [target.sessionId], "replaced", session.sessionId);
    return {};
}
