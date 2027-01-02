/**
 * The background work and subagent cost read from hook payloads: what starts,
 * stops and ends a command or a monitor, and which output file may be read.
 */

import { describe, expect, it } from "vitest";
import { parseTotals } from "@/lib/agents/session-changes";
import { hookSubagentRef, subagentTreeFromEvents } from "@/lib/agents/session-subagents";
import {
    applyBackground,
    mayEndTasks,
    NO_LIVE_STATE,
    shellOutputPath,
    storedLiveState,
    type LiveState
} from "@/lib/agents/session-background";

const post = (tool: string, input: unknown, response: unknown, id = "toolu_1") => ({
    hook_event_name: "PostToolUse",
    tool_name: tool,
    tool_use_id: id,
    tool_input: input,
    tool_response: response
});

function run(...payloads: unknown[]): LiveState {
    return payloads.reduce<LiveState>(
        (state, payload, at) => applyBackground(state, payload, at) ?? state,
        NO_LIVE_STATE
    );
}

describe("applyBackground", () => {
    const shell = post("Bash", { command: "npm run dev" }, { backgroundTaskId: "b1" });

    it("keeps a background command and a monitor", () => {
        const state = run(shell, post("Monitor", { description: "CI" }, { taskId: "m1" }));
        expect(state.tasks.map((task) => [task.id, task.kind, task.state])).toEqual([
            ["b1", "shell", "running"],
            ["m1", "monitor", "running"]
        ]);
        expect(state.tasks[0]!.command).toBe("npm run dev");
    });

    it("reads Polaris's own engine's answer", () => {
        const state = run(
            post("Bash", { command: "sleep 9" }, "Command running in the background with ID: shell_1. Read it.")
        );
        expect(state.tasks[0]!.id).toBe("shell_1");
    });

    it("stops the one named, and ends the ones the turn no longer lists", () => {
        expect(run(shell, post("TaskStop", { task_id: "b1" }, {})).tasks[0]!.state).toBe("stopped");
        const ended = run(shell, { hook_event_name: "Stop", background_tasks: [] });
        expect(ended.tasks[0]).toMatchObject({ state: "ended", endedAt: 1 });
    });

    it("adds what only the turn's end names, and leaves subagents to the tree", () => {
        const state = run({
            hook_event_name: "Stop",
            background_tasks: [
                { id: "w1", type: "monitor", status: "running", command: "tail -f log" },
                { id: "s1", type: "subagent", status: "running" }
            ]
        });
        expect(state.tasks.map((task) => task.id)).toEqual(["w1"]);
    });

    it("keeps what a subagent spent, by its launching call", () => {
        expect(run(post("Agent", {}, { totalTokens: 1234.4 }, "toolu_9")).tokens).toEqual({
            toolu_9: 1234
        });
    });

    it("changes nothing for what it does not know", () => {
        expect(applyBackground(NO_LIVE_STATE, { hook_event_name: "Stop" }, 0)).toBeNull();
        expect(applyBackground(NO_LIVE_STATE, null, 0)).toBeNull();
        expect(applyBackground(NO_LIVE_STATE, post("Read", {}, {}), 0)).toBeNull();
        expect(mayEndTasks({ hook_event_name: "SessionEnd" })).toBe(true);
        expect(storedLiveState("junk")).toEqual(NO_LIVE_STATE);
    });
});

describe("shellOutputPath", () => {
    const text = "Command running in background with ID: b1. Output is being written to: /tmp/claude-1/x/tasks/b1.output. You will be told.";

    it("reads only the task's own output file", () => {
        expect(shellOutputPath(text, "b1")).toBe("/tmp/claude-1/x/tasks/b1.output");
        expect(shellOutputPath(text, "b2")).toBeNull();
        expect(shellOutputPath("b1 Output is being written to: /etc/passwd", "b1")).toBeNull();
        expect(shellOutputPath("b1 Output is being written to: /a/../tasks/b1.output", "b1")).toBeNull();
    });
});

describe("a subagent sent to the background", () => {
    const stored = (kind: string, payload: Record<string, unknown>, at: number) => ({
        kind,
        detail: "Agent: look",
        subject: "Agent",
        at,
        ...hookSubagentRef(payload)
    });
    const launch = stored("tool.start", { ...post("Agent", { subagent_type: "Explore" }, undefined), hook_event_name: "PreToolUse" }, 1);
    const answered = stored("tool.end", post("Agent", {}, { status: "async_launched" }), 2);
    const turn = { kind: "turn.end", detail: "", subject: "", agentId: null, agentType: null, ref: null, at: 3 };

    it("stays running past the call and the turn, and ends with the session", () => {
        expect(subagentTreeFromEvents([launch, answered, turn])[0]!.status).toBe("running");
        const over = subagentTreeFromEvents([launch, answered, { ...turn, kind: "session.end" }]);
        expect(over[0]!.status).toBe("stopped");
    });
});

describe("parseTotals", () => {
    it("reads the sum line only", () => {
        expect(parseTotals("noise\npolaris-changes: totals 12 3\n")).toEqual({ added: 12, removed: 3 });
        expect(parseTotals("nothing")).toBeNull();
    });
});
