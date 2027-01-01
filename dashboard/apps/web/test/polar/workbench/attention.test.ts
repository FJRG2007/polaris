import { describe, expect, it } from "vitest";
import { attentionItems } from "@/lib/polar/workbench/attention";

const row = (id: string, state: string) => ({ id, title: id, state });

describe("what needs the person", () => {
    it("lists who waits longest first, then what finished unseen", () => {
        const items = attentionItems(
            [row("new", "waiting"), row("done", "idle"), row("old", "waiting"), row("seen", "idle")],
            new Set(["done", "old"])
        );
        expect(items.map((item) => [item.id, item.why])).toEqual([
            ["old", "asking"],
            ["new", "asking"],
            ["done", "unread"]
        ]);
    });
});
