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

const TURN = { awaitingApproval: false, interrupted: false, usedTools: true, tokens: 0 };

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

describe("trying a failed turn again", () => {
    const MINUTE = 60_000;
    const working = (retry?: { count: number; at: number }): finishes.PolarFinish => ({
        ...finishes.newFinish("pull", NOW),
        ...(retry ? { retry } : {})
    });

    it("waits five minutes, then twice as long each time, never over an hour", () => {
        let retry: { count: number; at: number } | undefined;
        let at = NOW;
        const waits: number[] = [];
        for (let n = 0; n < 7; n++) {
            let minutes = 0;
            let due: { count: number; at: number } | null = null;
            while (!due) due = finishes.retryDue(working(retry), at, at + ++minutes * MINUTE);
            waits.push(minutes);
            retry = due;
            at = due.at;
        }
        expect(waits).toEqual([5, 10, 20, 40, 60, 60, 60]);
    });

    it("counts from the last try when nothing was heard after it", () => {
        const tried = { count: 1, at: NOW };
        const failedAt = NOW - 30 * MINUTE;
        expect(finishes.retryDue(working(tried), failedAt, NOW + 5 * MINUTE)).toBeNull();
        expect(finishes.retryDue(working(tried), failedAt, NOW + 10 * MINUTE)?.count).toBe(2);
    });

    it("starts over after hours of work without a failure", () => {
        const tried = { count: 5, at: NOW - 5 * 60 * MINUTE };
        expect(finishes.retryDue(working(tried), NOW, NOW + 5 * MINUTE)?.count).toBe(1);
    });
});

describe("the goal of a task left on its own", () => {
    it("gets days and turns to spare, where a typed goal keeps its hour", () => {
        const alone = goals.newGoal("g1", "x", NOW, "pull");
        expect(alone.deadline - NOW).toBeGreaterThanOrEqual(7 * 24 * 60 * 60_000);
        expect(alone.maxTurns).toBeGreaterThanOrEqual(1_000);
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

    it("goes on through a thousand turns that move the work", () => {
        let goal = goals.newGoal("g1", "x", NOW, "pull");
        for (let turn = 0; turn < 1_000; turn++) {
            const outcome = { ...TURN, lines: `+${turn} -0` };
            goal = goals.goalAfterTurn(goal, outcome, { verdict: "not_met", reason: "" }, NOW)!;
            expect(goals.continuesAfter(goal)).toBe(true);
        }
    });

    it("stops going round in circles, and counts again once something changes", () => {
        let goal = goals.newGoal("g1", "x", NOW, "pull");
        const turn = (lines: string) =>
            (goal = goals.goalAfterTurn(
                goal,
                { ...TURN, lines },
                { verdict: "not_met", reason: "" },
                NOW
            )!);
        for (let n = 0; n < goals.GOAL_STILL_MAX; n++) turn("+1 -0");
        expect(goals.continuesAfter(goal)).toBe(true);
        turn("+2 -0");
        for (let n = 0; n < goals.GOAL_STILL_MAX; n++) turn("+2 -0");
        expect(goal.verdict).toBe("idle");
        expect(goals.continuesAfter(goal)).toBe(false);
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
