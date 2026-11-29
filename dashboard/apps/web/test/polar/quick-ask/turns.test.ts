import { describe, expect, it } from "vitest";
import { alternatingTurns, QUICK_ASK_TURNS_MAX, quickTurns } from "@/lib/polar/quick-ask";

const text = (role: string, value: string) => ({ role, parts: [{ type: "text", text: value }] });

describe("quick answer history", () => {
    it("never starts on Polar's turn once the oldest turns are cut", () => {
        // 41 turns, user first: keeping the newest 40 would start on an answer.
        const messages = Array.from({ length: QUICK_ASK_TURNS_MAX + 1 }, (_, index) =>
            text(index % 2 === 0 ? "user" : "assistant", `turn ${index}`)
        );
        const turns = quickTurns(messages);
        expect(turns[0]?.role).toBe("user");
        expect(turns.at(-1)).toEqual({ role: "user", text: `turn ${QUICK_ASK_TURNS_MAX}` });
        expect(turns.length).toBeLessThanOrEqual(QUICK_ASK_TURNS_MAX);
    });

    it("joins two questions in a row whose answer failed and was left empty", () => {
        const turns = quickTurns([text("user", "first"), text("assistant", ""), text("user", "again")]);
        expect(turns).toEqual([{ role: "user", text: "first\n\nagain" }]);
    });

    it("alternates whatever a client sends", () => {
        expect(
            alternatingTurns([
                { role: "assistant", text: "hi" },
                { role: "user", text: "a" },
                { role: "assistant", text: "b" },
                { role: "assistant", text: "c" },
                { role: "user", text: "d" }
            ])
        ).toEqual([
            { role: "user", text: "a" },
            { role: "assistant", text: "b\n\nc" },
            { role: "user", text: "d" }
        ]);
        expect(alternatingTurns([{ role: "assistant", text: "only" }])).toEqual([]);
    });
});
