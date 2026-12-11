/**
 * The list's "typing..." comes from one store fed by the stream, and goes on
 * its own a few seconds after the last frame.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/chat/use-chat-stream", () => ({ useChatStream: () => undefined }));

const typing = await import("@/app/(app)/chat/typing-everywhere");

afterEach(() => typing.resetTyping());

describe("who is typing", () => {
    it("keeps a typist for a few seconds after their last frame", () => {
        const entry = { userId: "ana", name: "Ana", activity: "typing" as const, at: 1_000 };
        expect(typing.typistsAt([entry], 1_000 + typing.TYPING_TTL_MS - 1)).toEqual([entry]);
        expect(typing.typistsAt([entry], 1_000 + typing.TYPING_TTL_MS)).toEqual([]);
    });

    it("returns the same list when nothing expired, so a row does not draw again", () => {
        const list = [{ userId: "ana", name: "Ana", activity: "typing" as const, at: 1_000 }];
        expect(typing.typistsAt(list, 1_500)).toBe(list);
    });

    it("drops a writer the moment their message lands, Polar included", () => {
        const ana = { userId: "ana", name: "Ana", activity: "typing" as const, at: 1_000 };
        const polar = { userId: "polar", name: "Polar", activity: "typing" as const, at: 1_000 };
        expect(typing.withoutWriters([ana, polar], [{ authorId: null, fromAgent: "polar" }])).toEqual([ana]);
        expect(typing.withoutWriters([ana, polar], [{ authorId: "ana" }])).toEqual([polar]);
        const both = [ana, polar];
        expect(typing.withoutWriters(both, [{ authorId: "bea" }])).toBe(both);
    });

    it("stops the list's dots when a message arrives, and only Polar's when it answers in place", () => {
        const ana = { userId: "ana", name: "Ana", activity: "typing" as const, at: Date.now() };
        const polar = { userId: "polar", name: "Polar", activity: "typing" as const, at: Date.now() };
        typing.noteTyping("c1", ana);
        typing.noteTyping("c1", polar);
        typing.stopTyping("c1", new Set(["polar"]));
        expect(typing.typistsAt([ana], Date.now())).toEqual([ana]);
        typing.stopTyping("c1");
        typing.noteTyping("c2", ana);
        typing.stopTyping("c2");
        // Nothing left to stop: a second call is a no-op.
        expect(() => typing.stopTyping("c2")).not.toThrow();
    });
});

describe("a conversation's typists", () => {
    const ana = { userId: "ana", name: "Ana", activity: "typing" as const, at: 1_000 };

    it("keeps the same list when a typist repeats their frame", () => {
        const seen = new Map<string, number>();
        const once = typing.withTypist([], ana, seen);
        const again = typing.withTypist(once, { ...ana, at: 3_500 }, seen);
        expect(again).toBe(once);
        expect(seen.get("ana")).toBe(3_500);
    });

    it("makes a new list when the activity changes", () => {
        const seen = new Map<string, number>();
        const once = typing.withTypist([], ana, seen);
        const recording = typing.withTypist(once, { ...ana, activity: "recording" as const, at: 2_000 }, seen);
        expect(recording).not.toBe(once);
        expect(recording).toEqual([{ ...ana, activity: "recording", at: 2_000 }]);
    });

    it("expires on the latest frame, not the first", () => {
        const seen = new Map<string, number>();
        const list = typing.withTypist(typing.withTypist([], ana, seen), { ...ana, at: 3_000 }, seen);
        expect(typing.liveTypists(list, seen, 1_000 + typing.TYPING_TTL_MS)).toBe(list);
        expect(typing.liveTypists(list, seen, 3_000 + typing.TYPING_TTL_MS)).toEqual([]);
        expect(seen.has("ana")).toBe(false);
    });
});
