/**
 * A goal held by the person or resting until something happens: nothing is
 * judged or sent meanwhile, and that time is not taken off its clock.
 */

import { describe, expect, it } from "vitest";
import * as goals from "@/lib/polar/goals";

const NOW = Date.parse("2027-01-01T10:00:00Z");
const goal = () => goals.newGoal("g", "Ship it", NOW);
const outcome = { awaitingApproval: false, interrupted: false, usedTools: true, tokens: 0 };

describe("asking to wait", () => {
    it("reads a span, a date, checks and an answer from the last line", () => {
        expect(goals.parseWait("Done for now.\nWAIT 30m", NOW)?.until).toBe(NOW + 30 * 60_000);
        expect(goals.parseWait("`WAIT UNTIL 2027-01-02T10:00:00Z`.", NOW)?.until).toBe(NOW + 86_400_000);
        expect(goals.parseWait("WAIT FOR CHECKS", NOW)?.for).toBe("checks");
        expect(goals.parseWait("WAIT FOR ANSWER", NOW)?.until).toBeNull();
    });

    it("is not read from a sentence, and never lasts past a week", () => {
        expect(goals.parseWait("WAIT 30m\nand then I carried on", NOW)).toBeNull();
        expect(goals.parseWait("We should wait 30m", NOW)).toBeNull();
        expect(goals.parseWait("WAIT 999d", NOW)?.until).toBe(NOW + goals.GOAL_WAIT_MAX_MS);
    });
});

describe("a held goal", () => {
    it("is neither judged nor continued, and gets its time back", () => {
        const held = goals.pauseGoal(goal(), NOW);
        expect(goals.goalAfterTurn(held, outcome, null, NOW)).toBeNull();
        expect(goals.goalHasRoom(held, NOW)).toBe(false);
        const resumed = goals.resumeGoal(held, NOW + 5_000);
        expect(resumed.deadline).toBe(goal().deadline + 5_000);
        expect(goals.readGoal(resumed)).not.toBeNull();
    });

    it("does not continue while it rests, and the rest is off the clock", () => {
        const resting = { ...goal(), verdict: "not_met" as const, waiting: goals.parseWait("WAIT 1h", NOW) };
        expect(goals.continuesAfter(resting)).toBe(false);
        expect(goals.wakeGoal(resting, NOW + 3_600_000).deadline).toBe(goal().deadline + 3_600_000);
    });
});
