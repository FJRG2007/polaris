import { describe, expect, it } from "vitest";
import { agentChatTree } from "@/lib/polar/always-on/chat-tree";
import { notesFromFile } from "@/lib/polar/always-on/import-notes";

const chat = (id: string, day: number, branchRootId: string | null = null) => ({
    id,
    title: id,
    branchRootId,
    updatedAt: `2029-06-${String(day).padStart(2, "0")}T00:00:00.000Z`
});

describe("an agent's chats", () => {
    it("puts home first and each branch under its chat", () => {
        const tree = agentChatTree(
            [chat("new", 9), chat("home", 1), chat("old", 2), chat("fork", 8, "old")],
            "home"
        );
        expect(tree.map((node) => node.id)).toEqual(["home", "new", "old", "fork"]);
        expect(tree[0]!.home).toBe(true);
        expect(tree[3]!.branch).toBe(true);
    });

    it("keeps a branch whose first chat is gone", () => {
        expect(agentChatTree([chat("fork", 8, "gone")], "home")[0]!.branch).toBe(false);
    });
});

describe("notes read from a memory file", () => {
    it("makes one note per heading and ignores headings inside code", () => {
        const text = "intro\n# Style\nShort.\n```\n# not one\n```\n## Empty\n";
        expect(notesFromFile("MEMORY.md", text)).toEqual([
            { name: "MEMORY", body: "intro" },
            { name: "Style", body: "Short.\n```\n# not one\n```" }
        ]);
    });
});
