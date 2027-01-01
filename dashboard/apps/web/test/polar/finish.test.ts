/**
 * Work left to finish on its own: how long its goal may run, when the agent's
 * own word counts as done, and the one rule that matters most - a pull request
 * is merged only when it is green, settled and nobody objects.
 */

import * as goals from "@/lib/polar/goals";
import { describe, expect, it } from "vitest";
import * as finishes from "@/lib/polar/finish";

const NOW = Date.UTC(2026, 11, 31, 1, 0, 0);
const LATER = NOW + 24 * 60 * 60_000;

const opened = (at = NOW - 10 * 60_000): finishes.PolarFinish => ({
    mode: "merge",
    status: "opened",
    number: 7,
    at,
    reason: null
});

const green = (over: Partial<finishes.MergeFacts> = {}): finishes.MergeFacts => ({
    state: "open",
    draft: false,
    mergeState: "clean",
    pending: 0,
    failed: 0,
    changesRequested: false,
    openThreads: 0,
    reviewing: false,
    busy: false,
    ...over
});

describe("mergeStep", () => {
    it("merges what is green, settled and unopposed", () => {
        expect(finishes.mergeStep(opened(), green(), LATER, NOW)).toBe("merge");
    });

    it.each([
        ["a check still runs", { pending: 1 }],
        ["a check failed", { failed: 1 }],
        ["GitHub reports a failing status", { mergeState: "unstable" }],
        ["GitHub has not worked it out yet", { mergeState: "unknown" }],
        ["it conflicts", { mergeState: "dirty" }],
        ["it is a draft", { draft: true }],
        ["somebody asked for changes", { changesRequested: true }],
        ["a comment is open", { openThreads: 1 }],
        ["the reviewer is still reading", { reviewing: true }],
        ["the agent is still working", { busy: true }],
        ["GitHub did not answer", { state: null }]
    ] satisfies [string, Partial<finishes.MergeFacts>][])("waits while %s", (_, over) => {
        expect(finishes.mergeStep(opened(), green(over), LATER, NOW)).toBe("wait");
    });

    it("waits right after a push, before its checks have registered", () => {
        expect(finishes.mergeStep(opened(NOW - 30_000), green(), LATER, NOW)).toBe("wait");
    });

    it("brings a branch that fell behind up to date", () => {
        expect(finishes.mergeStep(opened(), green({ mergeState: "behind" }), LATER, NOW)).toBe(
            "update"
        );
    });

    it("says a person has to approve only once blocked for a while", () => {
        const blocked = green({ mergeState: "blocked" });
        expect(finishes.mergeStep(opened(NOW - 5 * 60_000), blocked, LATER, NOW)).toBe("wait");
        expect(finishes.mergeStep(opened(NOW - 20 * 60_000), blocked, LATER, NOW)).toBe(
            "protected"
        );
    });

    it("gives up at the deadline, and still merges one that is ready then", () => {
        expect(finishes.mergeStep(opened(), green({ failed: 1 }), NOW, NOW)).toBe("late");
        expect(finishes.mergeStep(opened(), green(), NOW, NOW)).toBe("merge");
    });

    it("follows what somebody did on GitHub", () => {
        expect(finishes.mergeStep(opened(), green({ state: "merged" }), LATER, NOW)).toBe("merged");
        expect(finishes.mergeStep(opened(), green({ state: "closed" }), LATER, NOW)).toBe("closed");
    });
});

describe("the goal of a task left on its own", () => {
    it("gets a day and a hundred turns, where a typed goal keeps its hour", () => {
        const alone = goals.newGoal("g1", "x", NOW, "pull");
        expect(alone.deadline - NOW).toBe(24 * 60 * 60_000);
        expect(alone.maxTurns).toBe(100);
        expect(alone.finish).toEqual({
            mode: "pull",
            status: "working",
            number: null,
            at: NOW,
            reason: null
        });
        const typed = goals.newGoal("g2", "x", NOW);
        expect(typed.deadline - NOW).toBe(60 * 60_000);
        expect("finish" in typed).toBe(false);
    });

    it("reads back what was stored, and goals from before it existed", () => {
        const alone = goals.newGoal("g1", "x", NOW, "merge");
        expect(goals.readGoal(JSON.parse(JSON.stringify(alone)))).toEqual(alone);
        const typed = goals.newGoal("g2", "x", NOW);
        expect(goals.readGoal(JSON.parse(JSON.stringify(typed)))).toEqual(typed);
    });

    it("quotes the task and never outgrows a goal's length", () => {
        const condition = finishes.finishCondition("a".repeat(20_000));
        expect(condition.length).toBeLessThanOrEqual(goals.GOAL_CONDITION_MAX);
        expect(finishes.isFinishCondition(condition)).toBe(true);
        expect(finishes.isFinishCondition("the tests pass")).toBe(false);
    });

    it("tells the agent nobody is there, only when nobody is", () => {
        expect(goals.continuationText(goals.newGoal("g1", "x", NOW, "pull"))).toContain(
            "Nobody is there"
        );
        expect(goals.continuationText(goals.newGoal("g2", "x", NOW))).not.toContain(
            "Nobody is there"
        );
    });
});

describe("saysDone", () => {
    it.each(["TASK COMPLETE", "All tests pass.\n\n**TASK COMPLETE**", "TASK COMPLETE.\n"])(
        "reads %j",
        (text) => {
            expect(finishes.saysDone(text)).toBe(true);
        }
    );
    it.each(["", "I will say TASK COMPLETE once done", "TASK COMPLETE\n1\n2\n3\n4"])(
        "ignores %j",
        (text) => {
            expect(finishes.saysDone(text)).toBe(false);
        }
    );
});
