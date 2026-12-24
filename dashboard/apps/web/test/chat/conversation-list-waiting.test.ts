/**
 * The rail's kept copy is drawn with the badge's per-conversation counts laid
 * over it, so a message that arrived since the copy was kept shows its count on
 * the first paint instead of when the server's read lands.
 */

import { describe, expect, it } from "vitest";
import { withWaiting } from "@/lib/chat/conversation-list";
import type { ChatChannelView } from "@/lib/chat/chat-service";

const KEPT_AT = "2026-12-01T00:00:00.000Z";

function row(id: string, unread = 0): ChatChannelView {
    return { id, name: id, unread, lastMessageAt: KEPT_AT } as unknown as ChatChannelView;
}

describe("withWaiting", () => {
    it("raises a kept count to what the badge says is waiting, and moves the row's time", () => {
        const at = Date.parse("2026-12-02T10:00:00.000Z");
        const [drawn] = withWaiting([row("a")], [{ id: "a", unread: 3, at }]);
        expect(drawn?.unread).toBe(3);
        expect(drawn?.lastMessageAt).toBe("2026-12-02T10:00:00.000Z");
    });

    it("never lowers a count or touches a row the badge does not name", () => {
        const kept = [row("a", 5), row("b", 2)];
        const drawn = withWaiting(kept, [{ id: "a", unread: 1, at: null }]);
        expect(drawn[0]).toBe(kept[0]);
        expect(drawn[1]).toBe(kept[1]);
    });

    it("keeps a newer time the copy already has", () => {
        const at = Date.parse("2026-11-30T00:00:00.000Z");
        const [drawn] = withWaiting([row("a")], [{ id: "a", unread: 2, at }]);
        expect(drawn?.unread).toBe(2);
        expect(drawn?.lastMessageAt).toBe(KEPT_AT);
    });

    it("hands the rows back unchanged when the badge names nothing", () => {
        const kept = [row("a")];
        expect(withWaiting(kept, undefined)).toBe(kept);
        expect(withWaiting(kept, [])).toBe(kept);
    });
});
