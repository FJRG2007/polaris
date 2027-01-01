import { describe, expect, it } from "vitest";
import { dueForCompaction } from "@/lib/agents/idle-compact-rule";

const now = new Date("2029-06-14T12:00:00Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
const due = {
    state: "idle",
    cli: "claude",
    contextTokens: 180_000,
    lastEventAt: ago(10),
    lastUserAt: ago(20),
    compactedAt: null,
    now
};

describe("compacting an idle session", () => {
    it("takes a long conversation that has sat for a few minutes", () => {
        expect(dueForCompaction(due)).toBe(true);
    });

    it("leaves a short, fresh, cold, busy or unknown one alone", () => {
        expect(dueForCompaction({ ...due, contextTokens: 20_000 })).toBe(false);
        expect(dueForCompaction({ ...due, lastEventAt: ago(1) })).toBe(false);
        expect(dueForCompaction({ ...due, lastEventAt: ago(90) })).toBe(false);
        expect(dueForCompaction({ ...due, state: "working" })).toBe(false);
        expect(dueForCompaction({ ...due, cli: "aider" })).toBe(false);
    });

    it("does it once for each thing the person asked", () => {
        expect(dueForCompaction({ ...due, compactedAt: ago(15) })).toBe(false);
        expect(dueForCompaction({ ...due, compactedAt: ago(30) })).toBe(true);
    });
});
