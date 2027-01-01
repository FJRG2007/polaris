/**
 * Agent sessions on a deck's keys: how many are working, what one is waiting to
 * be allowed, and allowing or declining it. An allow is for that one request,
 * never "always", and asks for a second press. A question or a plan needs words,
 * so it is answered on its screen and never from a key.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { translatorFor } from "@/lib/i18n/translate";
import type { CoreDeckAction } from "./core-actions";
import { ASK_TOOLS } from "@/lib/agents/session-asks";
import { getSession } from "@/lib/agents/session-service";
import * as permissions from "@/lib/agents/session-permissions";
import type { DeckCaller, DeckRunResult, DeckState } from "./types";

/** The caller's own requests somebody can still answer, oldest first. */
function waitingWhere(userId: string) {
    return {
        status: "pending",
        tool: { notIn: [...ASK_TOOLS] },
        createdAt: { gte: new Date(Date.now() - permissions.PERMISSION_WAIT_MS) },
        session: { startedById: userId }
    };
}

async function oldestWaiting(userId: string) {
    return prisma.agentPermissionRequest.findFirst({
        where: waitingWhere(userId),
        orderBy: { createdAt: "asc" },
        select: { id: true, tool: true, session: { select: { title: true } } }
    });
}

/**
 * The request each deck last drew, and since when. A press answers only what
 * its key was showing: when that one was answered elsewhere, the next in line is
 * drawn first and never allowed by a press meant for the one before.
 */
const shown = new Map<string, { id: string; since: number }>();
const SHOWN_MOST = 2_000;
/** How long a request has to have been on the key before a press counts. */
export const SEEN_MS = 1_500;

const deckOf = (caller: DeckCaller) => `${caller.userId}:${caller.keyId ?? ""}`;

function noteShown(caller: DeckCaller, id: string | null): void {
    const deck = deckOf(caller);
    const held = shown.get(deck);
    if (held && held.id === id) return;
    shown.delete(deck);
    if (!id) return;
    shown.set(deck, { id, since: Date.now() });
    const oldest = shown.keys().next().value;
    if (shown.size > SHOWN_MOST && oldest !== undefined) shown.delete(oldest);
}

function wasShown(caller: DeckCaller, id: string): boolean {
    const held = shown.get(deckOf(caller));
    return held?.id === id && Date.now() - held.since >= SEEN_MS;
}

async function requestState(caller: DeckCaller): Promise<DeckState> {
    const next = await oldestWaiting(caller.userId);
    noteShown(caller, next?.id ?? null);
    return next
        ? { tone: "warn", value: next.tool, detail: next.session.title }
        : { tone: "idle" };
}

async function answerOldest(caller: DeckCaller, choice: "allow" | "deny"): Promise<DeckRunResult> {
    const t = translatorFor(caller.locale, "api");
    const next = await oldestWaiting(caller.userId);
    if (!next) return { ok: false, message: t("deck.agents.nothing") };
    if (!wasShown(caller, next.id)) {
        noteShown(caller, next.id);
        return { ok: false, message: t("deck.agents.changed") };
    }
    const outcome = await permissions.answerPermission(
        next.id,
        choice,
        caller.userId,
        async (sessionId) => {
            const session = await getSession(sessionId, caller.userId);
            return session !== null && !core.isSessionOver(session.state);
        }
    );
    return outcome.ok ? { ok: true } : { ok: false, message: t("deck.agents.gone") };
}

export function agentDeckActions(): CoreDeckAction[] {
    const options = z.object({});
    return [
        {
            id: "agents.status",
            kind: "state",
            area: "polaris",
            icon: "bot",
            scope: "agents.read",
            options,
            fields: [],
            read: async (_options, caller) => {
                const [sessions, waiting] = await Promise.all([
                    prisma.agentSession.findMany({
                        where: { startedById: caller.userId, state: { in: ["starting", "working"] } },
                        select: { id: true },
                        take: 100
                    }),
                    prisma.agentPermissionRequest.count({ where: waitingWhere(caller.userId) })
                ]);
                const t = translatorFor(caller.locale, "api");
                return {
                    tone: waiting > 0 ? "warn" : sessions.length > 0 ? "ok" : "idle",
                    value: String(sessions.length),
                    ...(waiting > 0 ? { detail: t("deck.agents.waiting", { count: waiting }) } : {})
                };
            },
            wakes: "clock"
        },
        {
            id: "agents.approve",
            kind: "run",
            area: "polaris",
            icon: "check",
            scope: "agents.manage",
            options,
            fields: [],
            confirm: true,
            read: (_options, caller) => requestState(caller),
            run: (_options, caller) => answerOldest(caller, "allow"),
            wakes: "clock"
        },
        {
            id: "agents.decline",
            kind: "run",
            area: "polaris",
            icon: "x",
            scope: "agents.manage",
            options,
            fields: [],
            read: (_options, caller) => requestState(caller),
            run: (_options, caller) => answerOldest(caller, "deny"),
            wakes: "clock"
        },
        {
            id: "agents.open",
            kind: "open",
            area: "polaris",
            icon: "mic",
            scope: "agents.read",
            options,
            fields: [],
            path: "/polar"
        }
    ];
}
