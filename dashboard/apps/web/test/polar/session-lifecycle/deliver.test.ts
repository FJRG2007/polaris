/**
 * A message from outside a session's reply box - a scheduled task, a webhook,
 * another session - goes the way a typed one would and never further: behind
 * a running turn or an open question, straight in at the prompt, and a session
 * that ended starts again with it. Only a session the person started.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/agents/session-queue", () => ({}));
vi.mock("@/lib/agents/session-runtime", () => ({}));
vi.mock("@/lib/agents/session-prompt-queue", async () => {
    const core = await import("@polaris/core");
    return {
        shouldQueuePrompt: (state: string, waiting: number) =>
            state === "working" ||
            state === "waiting" ||
            (waiting > 0 && !core.isSessionOver(state as never))
    };
});
vi.mock("@/lib/agents/session-service", () => ({ readableFailure: () => "It could not be sent." }));

const { deliverIntoSession } = await import("@/lib/agents/session-deliver");

function ports(state: string, overrides: Record<string, unknown> = {}) {
    const calls: string[] = [];
    const session = { id: "s", ownerId: "me", state, work: null };
    const base = {
        session: vi.fn(async () => session),
        reopen: vi.fn(async () => {
            calls.push("reopen");
            return { session, queuedAt: null };
        }),
        deliverFirst: vi.fn(async () => {
            calls.push("first");
        }),
        queuedCount: vi.fn(async () => 0),
        queue: vi.fn(async () => {
            calls.push("queue");
            return true;
        }),
        deliverNext: vi.fn(async () => {
            calls.push("next");
            return true;
        }),
        sendNow: vi.fn(async () => {
            calls.push("send");
        }),
        ...overrides
    };
    return { ports: base as never, calls, base };
}

describe("delivering into a session", () => {
    it("types it at once when the agent is at its prompt", async () => {
        const { ports: p, calls } = ports("idle");
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ outcome: "sent" });
        expect(calls).toEqual(["send"]);
    });

    it.each(["working", "waiting", "queued", "starting"])(
        "queues it behind a %s session",
        async (state) => {
            const { ports: p, calls } = ports(state);
            expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ outcome: "queued" });
            expect(calls).toEqual(["queue"]);
        }
    );

    it("queues it behind messages already waiting, even at the prompt", async () => {
        const { ports: p, calls } = ports("idle", { queuedCount: async () => 2 });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ outcome: "queued" });
        expect(calls[0]).toBe("queue");
    });

    it("sends the queue on when the turn ended between the read and the write", async () => {
        let reads = 0;
        const { ports: p, calls } = ports("working", {
            session: async () => ({
                id: "s",
                ownerId: "me",
                state: reads++ === 0 ? "working" : "idle",
                work: null
            })
        });
        await deliverIntoSession("s", "me", "hi", p);
        expect(calls).toEqual(["queue", "next"]);
    });

    it("starts a session that failed again, with the message", async () => {
        const { ports: p, calls } = ports("failed");
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ outcome: "reopened" });
        await Promise.resolve();
        expect(calls).toEqual(["reopen", "first"]);
    });

    // BUG-0393: a webhook, a schedule or another session brought a session
    // somebody had stopped back to life.
    it("leaves a session somebody stopped stopped, unless its person sends it", async () => {
        const automatic = ports("stopped");
        expect(await deliverIntoSession("s", "me", "hi", automatic.ports)).toEqual({
            refusal: "stopped"
        });
        expect(automatic.calls).toEqual([]);
        const typed = ports("stopped");
        expect(await deliverIntoSession("s", "me", "hi", typed.ports, true)).toEqual({
            outcome: "reopened"
        });
        await Promise.resolve();
        expect(typed.calls).toEqual(["reopen", "first"]);
    });

    it("starts a session Polaris stopped to free a slot again, with the message", async () => {
        const { ports: p, calls } = ports("stopped", {
            session: async () => ({
                id: "s",
                ownerId: "me",
                state: "stopped",
                retired: true,
                work: null
            })
        });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ outcome: "reopened" });
        await Promise.resolve();
        expect(calls).toEqual(["reopen", "first"]);
    });

    it("says it is queued when the reopened session waits for a slot", async () => {
        const { ports: p } = ports("failed", {
            reopen: async () => ({ session: {}, queuedAt: 3 })
        });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ outcome: "queued" });
    });

    it("refuses a session whose work is held in its container", async () => {
        const { ports: p } = ports("stopped", {
            session: async () => ({
                id: "s",
                ownerId: "me",
                state: "stopped",
                work: { state: "kept" }
            })
        });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ refusal: "kept" });
    });

    it("refuses a session that is not the person's", async () => {
        const { ports: p } = ports("idle", { session: async () => null });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ refusal: "gone" });
    });

    it("refuses when the queue is full", async () => {
        const { ports: p } = ports("working", { queue: async () => false });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({ refusal: "queueFull" });
    });

    it("never throws, and names nothing internal", async () => {
        const { ports: p } = ports("idle", {
            sendNow: async () => {
                throw new Error("ssh: /home/x/.ssh/id_rsa denied");
            }
        });
        expect(await deliverIntoSession("s", "me", "hi", p)).toEqual({
            refusal: "failed",
            message: "It could not be sent."
        });
    });
});
