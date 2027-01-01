/**
 * The key a Code session started on a model group calls Polaris with. A group
 * holds no credential a tool could be handed, so the tool calls this instance's
 * model API and the group is resolved there, member by member.
 *
 * Signed (`scoped-model-token.ts`), stored nowhere, and accepted only while the
 * session is live and only for the group it was started on.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { MODEL_GROUP_PROVIDER } from "@/lib/polar/groups/shared";
import { mintScopedToken, readScopedToken, type TokenKind } from "@/lib/agents/scoped-model-token";

const KIND: TokenKind = { prefix: "sg.", label: "session-group" };

export function sessionGroupToken(sessionId: string): string {
    return mintScopedToken(KIND, sessionId);
}

/** Who a session key spends for, and the one model it may call; else null. */
export async function sessionForGroupToken(
    token: string
): Promise<{ sessionId: string; userId: string; model: string } | null> {
    const sessionId = readScopedToken(KIND, token, false);
    if (!sessionId) return null;
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { state: true, startedById: true, modelProvider: true, model: true }
    });
    if (!row?.startedById || !row.model || row.modelProvider !== MODEL_GROUP_PROVIDER) return null;
    const state = core.AGENT_SESSION_STATES.find((known) => known === row.state);
    if (!state || core.isSessionOver(state)) return null;
    return { sessionId, userId: row.startedById, model: `${MODEL_GROUP_PROVIDER}/${row.model}` };
}
