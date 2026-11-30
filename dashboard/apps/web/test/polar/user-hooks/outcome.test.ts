import { describe, expect, it } from "vitest";
import * as outcome from "@/lib/polar/user-hooks/outcome";

const run = (code: number | null, stdout = "", stderr = "", timedOut = false) => ({ code, stdout, stderr, timedOut });

describe("readCommandRun (exit codes and JSON)", () => {
    it("exit 2 blocks with stderr as the reason, on every blocking event", () => {
        for (const event of ["PreToolUse", "UserPromptSubmit", "Stop", "SubagentStop", "PreCompact", "PostToolUse"] as const) {
            const read = outcome.readCommandRun(event, run(2, "", "rm -rf is not allowed\n"), 60);
            expect(read.kind).toBe("block");
            expect(read.reason).toBe("rm -rf is not allowed");
        }
        expect(outcome.readCommandRun("PreToolUse", run(2), 60).decision).toBe("deny");
    });

    it("exit 2 stays a block on PreToolUse even when the JSON says allow", () => {
        const json = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } });
        const read = outcome.readCommandRun("PreToolUse", run(2, json, "no"), 60);
        expect(read.decision).toBe("deny");
        expect(read.kind).toBe("block");
    });

    it("another exit code is a non-blocking error naming the code and what it said", () => {
        const read = outcome.readCommandRun("PreToolUse", run(1, "", "boom"), 60);
        expect(read).toMatchObject({ kind: "error", reason: "exited with 1: boom", decision: null });
    });

    it("a timeout is a non-blocking error", () => {
        expect(outcome.readCommandRun("Stop", run(null, "", "", true), 5)).toMatchObject({
            kind: "error",
            reason: "it ran past 5 s and was stopped"
        });
    });

    it("plain stdout is context only on UserPromptSubmit, SessionStart and PreCompact", () => {
        expect(outcome.readCommandRun("UserPromptSubmit", run(0, "Today is Friday.\n"), 60).context).toBe("Today is Friday.");
        expect(outcome.readCommandRun("SessionStart", run(0, "branch main"), 60).context).toBe("branch main");
        expect(outcome.readCommandRun("PostToolUse", run(0, "formatted"), 60).context).toBe("");
    });

    it("reads PreToolUse's permissionDecision, reason and updatedInput", () => {
        const json = JSON.stringify({
            hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: "Database writes are not allowed",
                updatedInput: { command: "ls" }
            }
        });
        expect(outcome.readCommandRun("PreToolUse", run(0, json), 60)).toMatchObject({
            kind: "ok",
            decision: "deny",
            reason: "Database writes are not allowed",
            updatedInput: { command: "ls" }
        });
    });

    it("maps the deprecated approve and block on PreToolUse", () => {
        expect(outcome.readCommandRun("PreToolUse", run(0, '{"decision":"approve"}'), 60).decision).toBe("allow");
        expect(outcome.readCommandRun("PreToolUse", run(0, '{"decision":"block","reason":"x"}'), 60).decision).toBe("deny");
    });

    it("reads decision block with its reason on Stop, and continue false as a halt", () => {
        expect(outcome.readCommandRun("Stop", run(0, '{"decision":"block","reason":"Tests still fail"}'), 60)).toMatchObject({
            kind: "block",
            reason: "Tests still fail"
        });
        expect(outcome.readCommandRun("PostToolUse", run(0, '{"continue":false,"stopReason":"Enough"}'), 60).halt).toBe("Enough");
    });

    it("a JSON object of the wrong shape is a non-blocking error; text that is not one object is plain", () => {
        expect(outcome.readCommandRun("PreToolUse", run(0, '{"decision": 5}'), 60).kind).toBe("error");
        expect(outcome.readCommandRun("PreToolUse", run(0, "{not json"), 60)).toMatchObject({ kind: "ok", decision: null });
        expect(outcome.readCommandRun("PreToolUse", run(0, 'log line\n{"decision":"block"}'), 60).decision).toBeNull();
    });

    it("caps the context at Claude Code's 10,000 characters", () => {
        const read = outcome.readCommandRun("SessionStart", run(0, "x".repeat(20_000)), 60);
        expect(read.context.length).toBe(outcome.OUTPUT_CHARS_MOST + 1);
    });
});

describe("readHttpAnswer and readPromptAnswer", () => {
    it("a 2xx with no body goes ahead, JSON is the answer, anything else does not block", () => {
        expect(outcome.readHttpAnswer("PreToolUse", 204, "").kind).toBe("ok");
        expect(
            outcome.readHttpAnswer("PreToolUse", 200, '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"no"}}')
        ).toMatchObject({ decision: "deny", reason: "no" });
        expect(outcome.readHttpAnswer("PreToolUse", 500, '{"decision":"block"}')).toMatchObject({ kind: "error", decision: null });
        expect(outcome.readHttpAnswer("PreToolUse", 200, "ok")).toMatchObject({ kind: "error" });
    });

    it("a prompt's ok false blocks with its reason; ok true goes ahead; anything else does not block", () => {
        expect(outcome.readPromptAnswer("PreToolUse", '```json\n{"ok": false, "reason": "Touches prod"}\n```')).toMatchObject({
            kind: "block",
            decision: "deny",
            reason: "Touches prod"
        });
        expect(outcome.readPromptAnswer("Stop", '{"ok": true}').kind).toBe("ok");
        expect(outcome.readPromptAnswer("Stop", '{"ok": false, "reason": "x", "impossible": true}').impossible).toBe(true);
        expect(outcome.readPromptAnswer("Stop", "Sure!").kind).toBe("error");
    });
});

describe("combineResults", () => {
    const of = (json: object) => outcome.readCommandRun("PreToolUse", run(0, JSON.stringify(json)), 60);
    const decide = (permissionDecision: string, extra: object = {}) =>
        of({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, ...extra } });

    it("follows deny > defer > ask > allow", () => {
        const combined = outcome.combineResults([
            { label: "a", result: decide("allow") },
            { label: "b", result: decide("ask") },
            { label: "c", result: decide("deny", { permissionDecisionReason: "no" }) },
            { label: "d", result: decide("defer") }
        ]);
        expect(combined).toMatchObject({ decision: "deny", decisionReason: "no", ran: 4 });
        expect(outcome.combineResults([{ label: "a", result: decide("allow") }, { label: "b", result: decide("ask") }]).decision).toBe("ask");
    });

    it("drops a changed input when the call is denied, keeps it with allow", () => {
        const allowed = outcome.combineResults([{ label: "a", result: decide("allow", { updatedInput: { x: 1 } }) }]);
        expect(allowed.updatedInput).toEqual({ x: 1 });
        const denied = outcome.combineResults([
            { label: "a", result: decide("allow", { updatedInput: { x: 1 } }) },
            { label: "b", result: decide("deny") }
        ]);
        expect(denied.updatedInput).toBeNull();
    });

    it("turns failures into notices without blocking", () => {
        const combined = outcome.combineResults([{ label: "check.sh", result: outcome.readCommandRun("PreToolUse", run(3, "", "oops"), 60) }]);
        expect(combined).toMatchObject({ blocked: null, decision: null, notices: ["check.sh: exited with 3: oops"] });
    });

    it("puts PostToolUse feedback beside the result, or replaces it", () => {
        const after = outcome.combineResults([
            { label: "a", result: outcome.readCommandRun("PostToolUse", run(2, "", "lint failed"), 60) }
        ]);
        expect(outcome.postToolText("wrote file", after)).toBe("wrote file\n\nPostToolUse hook feedback:\nlint failed");
        const replaced = outcome.combineResults([
            {
                label: "a",
                result: outcome.readCommandRun("PostToolUse", run(0, '{"hookSpecificOutput":{"updatedToolOutput":"[redacted]"}}'), 60)
            }
        ]);
        expect(outcome.postToolText("secret", replaced)).toBe("[redacted]");
    });
});
