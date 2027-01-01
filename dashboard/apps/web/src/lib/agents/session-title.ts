/**
 * A Code session is named by a model once its first turn ends, the way Polar
 * names a chat thread (`lib/polar/titles.ts`) and the way Claude Code names a
 * session: a small model reads the first prompt and answer and writes a title
 * of a few words. OpenCode does the same with its hidden `title` agent on the
 * session's `small_model`. Until then the session carries the title its prompt
 * gave it (`promptTitle`), cleaned of tables and Markdown.
 *
 * Runs after every turn that ends while the title is still the prompt's, so a
 * title the model could not write is asked again next turn, and a session
 * started before this existed is renamed after its next turn. A title somebody
 * chose is never replaced: the write lands only over the title it read.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { askTitle } from "@/lib/polar/titles";
import { PLAIN_TURN } from "@/lib/polar/automatic";
import { automaticChoice } from "@/lib/polar/shared";
import { resolvePolarModel } from "@/lib/polar/models";
import { touchSession } from "@/lib/agents/session-live";
import { polarPreferences } from "@/lib/polar/preferences";
import { syncSessionHistorySoon } from "@/lib/agents/session-history";
import { isPromptTitle, promptTitle } from "@/lib/agents/session-title-text";
import {
    helperMaySpend,
    helperReasoning,
    polarHelperModel,
    recordHelperUsage
} from "@/lib/polar/helper-model";

export interface SessionTitlePorts {
    /** A title for the exchange from the owner's helper model, or null. */
    name: (userId: string, asked: string, answered: string) => Promise<string | null>;
    /** Store the turn's answer before it is read. */
    sync: (sessionId: string) => Promise<unknown>;
}

/** The owner's helper model (their pick, else Automatic's fastest), as the goal judge uses it. */
export async function helperTitle(userId: string, asked: string, answered: string): Promise<string | null> {
    const fallback = await resolvePolarModel(userId, automaticChoice("fast"), PLAIN_TURN);
    if (typeof fallback === "string") return null;
    const settings = await polarPreferences(userId).catch(() => null);
    const helper = await polarHelperModel(userId, fallback, settings?.helperModel ?? null);
    if (!(await helperMaySpend(userId, helper))) return null;
    const named = await askTitle(helper.resolved.model, asked, answered, helperReasoning(helper));
    await recordHelperUsage(userId, null, helper, named.usage);
    return named.title;
}

const PORTS: SessionTitlePorts = { name: helperTitle, sync: (sessionId) => syncSessionHistorySoon(sessionId) };

/** Sessions being named in this process, so two turn ends ask once. */
const running = new Set<string>();

/**
 * After a turn ends: name the session if it still carries its prompt's title.
 * Answers the title written, or null when nothing changed. Never throws.
 */
export async function titleSessionAfterTurn(
    sessionId: string,
    ports: SessionTitlePorts = PORTS
): Promise<string | null> {
    if (running.has(sessionId)) return null;
    running.add(sessionId);
    try {
        const row = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { title: true, startedById: true }
        });
        if (!row) return null;
        const first = await prisma.agentSessionMessage.findFirst({
            where: { sessionId, role: "user", kind: "text" },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { body: true, createdAt: true }
        });
        if (!first?.body.trim() || !isPromptTitle(row.title, first.body)) return null;
        let named: string | null = null;
        // A session with nobody behind it has no helper model to name it with.
        if (row.startedById) {
            await ports.sync(sessionId).catch(() => undefined);
            const answer = await prisma.agentSessionMessage.findFirst({
                where: { sessionId, role: "agent", kind: "text", createdAt: { gte: first.createdAt } },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                select: { body: true }
            });
            named = await ports.name(row.startedById, first.body, answer?.body ?? "").catch((error: unknown) => {
                console.warn(
                    `[agent-session] ${sessionId}: could not name the session: ${error instanceof Error ? error.message : String(error)}`
                );
                return null;
            });
        }
        // No model title: the prompt's cleaned one, so a title that was a
        // table's border is still fixed. It stays a placeholder for next turn.
        const next = named ?? promptTitle(first.body);
        if (!next || next === row.title) return null;
        const { count } = await prisma.agentSession.updateMany({
            where: { id: sessionId, title: row.title },
            data: { title: next }
        });
        if (count === 0) return null;
        touchSession(sessionId);
        return next;
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: could not name the session`, error);
        return null;
    } finally {
        running.delete(sessionId);
    }
}
