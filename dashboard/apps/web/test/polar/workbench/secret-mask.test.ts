import { describe, expect, it } from "vitest";
import { maskEntries, maskHunks, maskTodos } from "@/lib/polar/secret-mask";

const entry = {
    id: "1",
    at: "2027-01-01T00:00:00.000Z",
    type: "tool" as const,
    role: "command",
    text: "Bash",
    detail: "",
    step: { name: "Bash", kind: "command" as const, input: "API_KEY=abc123 ./run", output: "ok", state: "done" as const, ms: 1 }
};

describe("what a Code session shows", () => {
    it("masks a tool's input and leaves the original alone", () => {
        const masked = maskEntries([entry]);
        expect(masked[0]!.step!.input).toBe("API_KEY=[redacted] ./run");
        expect(entry.step.input).toBe("API_KEY=abc123 ./run");
    });

    it("answers the same list when nothing needs masking", () => {
        const plain = [{ ...entry, step: { ...entry.step, input: "ls" } }];
        expect(maskEntries(plain)).toBe(plain);
        const todos = [{ text: "Write the test", status: "pending" as const }];
        expect(maskTodos(todos)).toBe(todos);
    });

    it("masks a hunk's lines without renumbering it", () => {
        const hunks = [{ index: 3, oldStart: 1, removed: [], added: ["TOKEN=xyz"], before: [], after: [] }];
        const masked = maskHunks(hunks);
        expect(masked[0]).toMatchObject({ index: 3, added: ["TOKEN=[redacted]"] });
    });
});
