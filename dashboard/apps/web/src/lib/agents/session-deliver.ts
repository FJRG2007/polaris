/**
 * Hand a message to one of a person's own sessions from somewhere that is not
 * its reply box: a scheduled task firing into it, a webhook, another of their
 * sessions. There is no request around these, so nothing here reads cookies or
 * asks for a permission; the caller has already decided who is acting.
 *
 * The message goes the way a typed one would, and never further: into the
 * queue while a turn runs or a question is open (`session-prompt-queue`, sent
 * when the turn ends - a webhook never answers a permission prompt), straight
 * in when the agent is at its prompt, and to a session that ended on its own
 * (failed, or stopped by Polaris to free a slot) it starts it again on its own conversation, the way a reply to it
 * does. A session somebody stopped stays stopped: a webhook, a schedule or
 * another session never brings it back - only its person does. Only a session the
 * person started is reached: a webhook or a schedule is theirs, and so is the
 * session it may talk to.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import * as queue from "@/lib/agents/session-queue";
import * as runtime from "@/lib/agents/session-runtime";
import * as sessions from "@/lib/agents/session-service";
import * as promptQueue from "@/lib/agents/session-prompt-queue";

export type DeliveryOutcome =
    /** Typed into the agent now. */
    | "sent"
    /** Waiting behind the running turn, or the session's start. */
    | "queued"
    /** The session had ended and was started again with it. */
    | "reopened";

export type DeliveryRefusal =
    /** No such session that this person started. */
    | "gone"
    /** Its work is held in a kept container and cannot start again yet. */
    | "kept"
    /** Somebody stopped it, and only its person starts it again. */
    | "stopped"
    /** Its queue is full. */
    | "queueFull"
    /** The machine would not take it. */
    | "failed";

export type DeliveryResult =
    { outcome: DeliveryOutcome } | { refusal: DeliveryRefusal; message?: string };

/** The ports a delivery reaches, so the routing is asserted without a machine. */
export interface DeliveryPorts {
    session(sessionId: string, ownerId: string): Promise<sessions.SessionView | null>;
    reopen(sessionId: string, ownerId: string, text: string): Promise<queue.Admission | null>;
    deliverFirst(sessionId: string, text: string): Promise<void>;
    queuedCount(sessionId: string): Promise<number>;
    queue(sessionId: string, ownerId: string, text: string): Promise<boolean>;
    deliverNext(sessionId: string): Promise<boolean>;
    sendNow(session: sessions.SessionView, ownerId: string, text: string): Promise<void>;
}

const PORTS: DeliveryPorts = {
    session: async (sessionId, ownerId) => {
        const view = await sessions.getSession(sessionId, ownerId);
        // Reaching a session through a repository one owns is not enough: only
        // the person who started it may be talked to from outside its page.
        return view && view.ownerId === ownerId ? view : null;
    },
    reopen: (sessionId, ownerId, text) => queue.reopenSession(sessionId, ownerId, text),
    deliverFirst: async (sessionId, text) => {
        await runtime.deliverFirstPrompt(sessionId, text);
    },
    queuedCount: (sessionId) => promptQueue.queuedCount(sessionId),
    queue: (sessionId, ownerId, text) => promptQueue.queuePrompt(sessionId, ownerId, text, []),
    deliverNext: (sessionId) => promptQueue.deliverNextQueued(sessionId),
    sendNow: async (session, ownerId, text) => {
        const sent = await promptQueue.sendPromptNow(session, ownerId, text, []);
        if (sent.refusal) throw new Error("The message could not be sent.");
    }
};

/** Deliver `text` into a session `ownerId` started. Never throws. */
export async function deliverIntoSession(
    sessionId: string,
    ownerId: string,
    text: string,
    ports: DeliveryPorts = PORTS,
    /** The person themselves is sending it, which may start a stopped session
     *  again; anything automatic may not. */
    byPerson = false
): Promise<DeliveryResult> {
    try {
        const session = await ports.session(sessionId, ownerId);
        if (!session) return { refusal: "gone" };
        if (core.isSessionOver(session.state)) {
            if (session.work?.state === "kept") return { refusal: "kept" };
            if (session.state === "stopped" && !session.retired && !byPerson)
                return { refusal: "stopped" };
            const admission = await ports.reopen(sessionId, ownerId, text);
            if (admission) {
                if (admission.startError)
                    return {
                        refusal: "failed",
                        message: sessions.readableFailure(
                            admission.startError,
                            `reopening ${sessionId} for a delivery`
                        )
                    };
                if (admission.queuedAt !== null) return { outcome: "queued" };
                // The terminal is a clone and an install away; the delivery
                // waits for it on its own and records what happened.
                void ports.deliverFirst(sessionId, text).catch(() => undefined);
                return { outcome: "reopened" };
            }
            // Somebody started it again in the meantime: the live route below.
            const now = await ports.session(sessionId, ownerId);
            if (!now || core.isSessionOver(now.state)) return { refusal: "gone" };
            return await live(now, ownerId, text, ports);
        }
        // Awaited here, so a failure below is caught here.
        return await live(session, ownerId, text, ports);
    } catch (error) {
        return {
            refusal: "failed",
            message: sessions.readableFailure(error, `delivering into ${sessionId}`)
        };
    }
}

async function live(
    session: sessions.SessionView,
    ownerId: string,
    text: string,
    ports: DeliveryPorts
): Promise<DeliveryResult> {
    const waiting = await ports.queuedCount(session.id);
    // A session still queued for a slot or booting has no terminal to type
    // into yet (its first prompt goes first, and the queue after that turn),
    // and one mid-turn or asking a question finishes that first: behind it,
    // in order.
    if (
        core.isSessionQueued(session.state) ||
        session.state === "starting" ||
        promptQueue.shouldQueuePrompt(session.state, waiting)
    ) {
        if (!(await ports.queue(session.id, ownerId, text))) return { refusal: "queueFull" };
        // The turn may have ended between the read and the write.
        const now = await ports.session(session.id, ownerId);
        if (now && core.isSessionListening(now.state)) await ports.deliverNext(session.id);
        return { outcome: "queued" };
    }
    await ports.sendNow(session, ownerId, text);
    return { outcome: "sent" };
}
