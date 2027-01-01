import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/agents/session-artifacts", () => ({ discardSessionArtifacts: vi.fn() }));

const { transcriptRemoval } = await import("@/lib/agents/session-purge");

describe("removing a tool's transcript", () => {
    it("takes only a conversation file, and no path a shell would read", () => {
        expect(transcriptRemoval("~/.claude/projects/p/a.jsonl")).toBe(
            "rm -f -- ~/.claude/projects/p/a.jsonl"
        );
        expect(transcriptRemoval("~/.claude/projects/../x.jsonl")).toBeNull();
        expect(transcriptRemoval("~/.claude/projects/p/$(id).jsonl")).toBeNull();
        expect(transcriptRemoval("/etc/passwd")).toBeNull();
    });
});
