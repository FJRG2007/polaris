import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/chat/e2ee/sealed-chat", () => ({}));
vi.mock("@/app/(app)/chat/chat-reads", () => ({}));

const { reactionsDue, askFailed } = await import("@/app/(app)/chat/sealed-reactions");

const row = (id: string, sealedReactions = true) => ({ id, channelId: "c1", sealedReactions, reactions: [] }) as never;

describe("which sealed reaction sets a screen asks for", () => {
    it("asks for every row the first time, and only the new one when a message arrives", () => {
        const asked = new Map();
        const a = row("a");
        const b = row("b");
        expect(reactionsDue(asked, [a, b]).map((m: { id: string }) => m.id)).toEqual(["a", "b"]);
        // Own send: the optimistic row lands beside the same rows - nothing is re-read for the old ones.
        const mine = row("mine");
        expect(reactionsDue(asked, [a, b, mine]).map((m: { id: string }) => m.id)).toEqual(["mine"]);
        expect(reactionsDue(asked, [a, b, mine])).toEqual([]);
    });

    it("asks again for a row that was read again (a reaction changed it)", () => {
        const asked = new Map();
        const a = row("a");
        reactionsDue(asked, [a]);
        const changed = row("a");
        expect(reactionsDue(asked, [changed]).map((m: { id: string }) => m.id)).toEqual(["a"]);
    });

    it("skips rows that take no sealed sets, and asks again after a failed read", () => {
        const asked = new Map();
        const plain = row("p", false);
        const a = row("a");
        expect(reactionsDue(asked, [plain, a]).map((m: { id: string }) => m.id)).toEqual(["a"]);
        askFailed(asked, ["a"]);
        expect(reactionsDue(asked, [plain, a]).map((m: { id: string }) => m.id)).toEqual(["a"]);
    });

    it("keeps one record per screen", () => {
        const first = new Map();
        const second = new Map();
        const a = row("a");
        reactionsDue(first, [a]);
        expect(reactionsDue(second, [a]).map((m: { id: string }) => m.id)).toEqual(["a"]);
    });
});
