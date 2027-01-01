import { describe, expect, it } from "vitest";
import type { CodeToolStep } from "@/lib/polar/code-steps";
import { turnChanges, type TurnBlock } from "@/lib/polar/turn-changes";

const said = (role: string): TurnBlock => ({ kind: "message", entry: { role } });
const did = (...steps: [string, string][]): TurnBlock => ({
    kind: "actions",
    entries: steps.map(([name, input]) => ({
        step: { name, kind: "edit", input, output: "", state: "done", ms: null } as CodeToolStep
    }))
});

describe("what a turn changed", () => {
    it("lists each file once, under the turn's last block", () => {
        const blocks = [
            said("user"),
            did(["edit", "a.ts"], ["write", "b.ts"], ["edit", "a.ts"]),
            said("agent"),
            said("user"),
            did(["edit", '{"patch":"x"}'], ["read", "c.ts"])
        ];
        expect([...turnChanges(blocks, false)]).toEqual([[2, ["a.ts", "b.ts"]]]);
    });

    it("waits for a running turn to end", () => {
        const blocks = [said("user"), did(["edit", "a.ts"])];
        expect(turnChanges(blocks, true).size).toBe(0);
        expect(turnChanges(blocks, false).get(1)).toEqual(["a.ts"]);
    });
});
