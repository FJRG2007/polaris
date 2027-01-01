/**
 * The phone app's notifications: one frame per new message, decided by the
 * same read the corner toast uses, and a ring only for whoever the ring names.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Change = Record<string, unknown>;
let listener: ((change: Change) => void) | null = null;
const toastCalls: string[][] = [];
/** Fields laid over the one toast the read answers, per test. */
let toastExtra: Record<string, unknown> = {};

vi.mock("@/lib/session", () => ({
    backgroundUser: async () => ({ id: "me", isAdmin: false }),
    sessionCan: async () => true
}));
vi.mock("@/lib/i18n/reader-words", () => ({
    readerWords: async (namespace: string) => (key: string, values?: Record<string, string>) =>
        `${namespace}.${key}${values ? `(${Object.values(values).join(",")})` : ""}`
}));
vi.mock("@/lib/chat/stream-scope", () => ({
    holdStreamScope: () => ({
        reachable: () => new Set(["c1"]),
        resolvedAt: () => Date.now(),
        invalidate: () => {},
        refresh: async () => {},
        onResolved: () => {},
        release: () => {}
    })
}));
vi.mock("@/lib/chat/live", () => ({
    subscribeChatChanges: (next: (change: Change) => void) => {
        listener = next;
        return () => (listener = null);
    }
}));
/** The conversation each call belongs to, as the database answers it. */
const meetingChannels: Record<string, string> = { m1: "c1", m9: "c9" };
/** The call this account is sitting in on some device, per test. */
let seatedIn: { meetingId: string; channelId: string } | null = null;
vi.mock("@polaris/db", () => ({
    prisma: {
        meeting: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                meetingChannels[where.id] ? { channelId: meetingChannels[where.id] } : null
        }
    }
}));
vi.mock("@/lib/chat/meetings", () => ({
    callElsewhere: async () => (seatedIn ? { ...seatedIn, participantId: "p1", title: "Ana" } : null)
}));
vi.mock("@/lib/mobile/sign-in-approval", () => ({
    pendingApprovals: async () => [],
    pendingCodeNotices: () => [],
    subscribeSignInApprovals: () => () => undefined
}));
vi.mock("@/lib/chat/toasts", () => ({
    messageToasts: async (_actor: unknown, channels: string[]) => {
        toastCalls.push(channels);
        return [
            {
                channelId: "c1",
                messageId: "m1",
                conversation: "general",
                inChannel: true,
                direct: false,
                authorId: "u2",
                authorName: "Ana",
                excerpt: "Lunch?",
                media: null,
                at: new Date().toISOString(),
                ...toastExtra
            }
        ];
    }
}));

const { GET } = await import("@/app/api/mobile/notices/route");

async function open() {
    const response = await GET(new Request("https://polaris.example/api/mobile/notices"));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    // One read in flight at a time: a read that loses the race still resolves
    // later, with the bytes, and has to be the one that is awaited next.
    let pending: ReturnType<typeof reader.read> | null = null;
    const frames = async (wait = 600) => {
        const until = Date.now() + wait;
        while (Date.now() < until) {
            pending ??= reader.read();
            const next = await Promise.race([
                pending,
                new Promise<null>((resolve) => setTimeout(() => resolve(null), 50))
            ]);
            if (next) {
                pending = null;
                if (!next.done) text += decoder.decode(next.value);
            }
        }
        return text
            .split("\n\n")
            .filter((frame) => frame.startsWith("data: "))
            .map((frame) => JSON.parse(frame.slice(6)) as Record<string, unknown>);
    };
    return { response, frames, close: () => reader.cancel() };
}

beforeEach(() => {
    toastCalls.length = 0;
    toastExtra = {};
});
afterEach(() => {
    listener = null;
});

describe("the phone's notices", () => {
    it("streams a new message as the toast describes it", async () => {
        const stream = await open();
        expect(stream.response.headers.get("content-type")).toContain("text/event-stream");
        listener!({ channelId: "c1", kind: "posted", actorId: "u2" });
        listener!({ channelId: "c1", kind: "posted", actorId: "u2" });
        const frames = await stream.frames();
        expect(toastCalls).toEqual([["c1"]]);
        expect(frames).toEqual([
            {
                kind: "message",
                channelId: "c1",
                tag: "chat:c1",
                title: "components.messageToasts.inChannel(Ana,general)",
                body: "Lunch?",
                path: "/chat/c/c1"
            }
        ]);
        await stream.close();
    });

    it("says who sent a sealed message and 'New message', in the reader's words, never the server's line", async () => {
        toastExtra = { sealed: true, excerpt: "Sent a message" };
        const stream = await open();
        listener!({ channelId: "c1", kind: "posted", actorId: "u2" });
        const [frame] = await stream.frames();
        expect(frame).toMatchObject({
            kind: "message",
            title: "components.messageToasts.inChannel(Ana,general)",
            body: "components.messageToasts.sealedBody",
            sealed: true
        });
        await stream.close();
    });

    it("says nothing for an edit, its own message, or a conversation it is not in", async () => {
        const stream = await open();
        listener!({ channelId: "c1", kind: "posted", actorId: "u2", messageIds: ["m1"] });
        listener!({ channelId: "c1", kind: "posted", actorId: "me" });
        listener!({ channelId: "c9", kind: "posted", actorId: "u2" });
        expect(await stream.frames()).toEqual([]);
        expect(toastCalls).toEqual([]);
        await stream.close();
    });

    it("rings only for the people the ring names, and stops the ring when it ends", async () => {
        const stream = await open();
        const call = (state: string, audience?: string[]) =>
            listener!({ channelId: "c1", kind: "call", actorId: "u2", actorName: "Ana", audience, call: { meetingId: "x", state, count: 1 } });
        call("ringing", ["someone-else"]);
        call("ringing", ["me"]);
        call("ended");
        const frames = await stream.frames(200);
        expect(frames.map((frame) => [frame.kind, frame.title])).toEqual([
            ["call", "components.calls.calling(Ana)"],
            ["call-ended", ""]
        ]);
        expect(frames[0]).toMatchObject({ meetingId: "x", caller: "Ana" });
        // The end names the call too, so a phone that rang it under another tag stops it.
        expect(frames[1]).toMatchObject({ meetingId: "x" });
        await stream.close();
    });

    it("stops the ring when this person declines it on another device", async () => {
        const stream = await open();
        listener!({ channelId: "c1", kind: "call", actorId: "u2", actorName: "Ana", audience: ["me"], call: { meetingId: "m1", state: "ringing", count: 1 } });
        // Somebody else's decline, one for a call that does not exist, and one for
        // a conversation this person is not in, are not this phone's.
        listener!({ kind: "call-settled", actorId: "u3", audience: ["u3"], meetingId: "m1" });
        listener!({ kind: "call-settled", actorId: "me", audience: ["me"], meetingId: "other" });
        listener!({ kind: "call-settled", actorId: "me", audience: ["me"], meetingId: "m9" });
        listener!({ kind: "call-settled", actorId: "me", audience: ["me"], meetingId: "m1" });
        const frames = await stream.frames(200);
        expect(frames.map((frame) => [frame.kind, frame.tag])).toEqual([
            ["call", "call:c1"],
            ["call-ended", "call:c1"]
        ]);
        await stream.close();
    });

    it("stops the ring when this person answers it on any device, the phone's own page included", async () => {
        const stream = await open();
        listener!({ channelId: "c1", kind: "call", actorId: "u2", actorName: "Ana", audience: ["me"], call: { meetingId: "m1", state: "ringing", count: 1 } });
        // Joining is announced as the call moving, by the person who joined.
        listener!({ channelId: "c1", kind: "call", actorId: "me", actorName: "Me", call: { meetingId: "m1", state: "moved", count: 2 } });
        const frames = await stream.frames(200);
        expect(frames.map((frame) => [frame.kind, frame.tag, frame.meetingId])).toEqual([
            ["call", "call:c1", "m1"],
            ["call-ended", "call:c1", "m1"]
        ]);
        await stream.close();
    });

    it("never rings off its own call: a call this person starts is not a ring on their phone", async () => {
        const stream = await open();
        listener!({ channelId: "c1", kind: "call", actorId: "me", actorName: "Me", audience: ["u2"], call: { meetingId: "m1", state: "ringing", count: 1 } });
        expect(await stream.frames(200)).toEqual([]);
        await stream.close();
    });

    it("ends, on reconnecting, a ring declined or answered elsewhere while it was away", async () => {
        const { rememberDecline } = await import("@/lib/chat/declined-calls");
        rememberDecline("me", "m1");
        seatedIn = { meetingId: "m1", channelId: "c1" };
        try {
            const stream = await open();
            const frames = await stream.frames(200);
            // One end per call, however many ways it ended.
            expect(frames.map((frame) => [frame.kind, frame.tag, frame.meetingId])).toEqual([["call-ended", "call:c1", "m1"]]);
            await stream.close();
        } finally {
            seatedIn = null;
        }
    });
});
