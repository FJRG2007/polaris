/**
 * A read of the conversations keeps every row that did not change as the object
 * already drawn, so the memoized rail redraws only the rows that did (BUG-0239).
 */

import { describe, expect, it } from "vitest";
import type { ChatChannelView } from "@/lib/chat/chat-service";
import { ConversationList, keptRows } from "@/lib/chat/conversation-list";

function row(id: string, unread = 0): ChatChannelView {
    return { id, name: id, unread, lastMessageAt: "2026-12-01T00:00:00.000Z" } as unknown as ChatChannelView;
}

describe("keptRows", () => {
    it("keeps an unchanged row's object and takes a changed one", () => {
        const drawn = [row("a"), row("b")];
        const fresh = [row("a"), row("b", 1)];
        const kept = keptRows(drawn, fresh);
        expect(kept[0]).toBe(drawn[0]);
        expect(kept[1]).toBe(fresh[1]);
    });

    it("follows the fresh order and drops rows that are gone", () => {
        const drawn = [row("a"), row("b"), row("c")];
        const kept = keptRows(drawn, [row("c"), row("a")]);
        expect(kept.map((entry) => entry.id)).toEqual(["c", "a"]);
        expect(kept[0]).toBe(drawn[2]);
    });
});

describe("ConversationList", () => {
    it("draws the rows of an earlier answer when a later one says the same", () => {
        const list = new ConversationList();
        const first = [row("a"), row("b")];
        list.receive(first, list.ask());
        list.receive([row("a"), row("b", 2)], list.ask());
        expect(list.rows[0]).toBe(first[0]);
        expect(list.rows[1]?.unread).toBe(2);
    });
});
