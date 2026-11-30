import { describe, expect, it, vi } from "vitest";
import * as runner from "@/lib/polar/user-hooks/runner";
import type { HooksConfig } from "@/lib/polar/user-hooks/schema";

const never = new AbortController().signal;

describe("matchingHandlers", () => {
    const config: HooksConfig = {
        PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "a" }] },
            { matcher: "Edit|Write", hooks: [{ type: "command", command: "b" }] },
            { hooks: [{ type: "command", command: "a" }] }
        ],
        Stop: [{ matcher: "ignored", hooks: [{ type: "command", command: "c" }] }],
        SessionStart: [{ matcher: "resume", hooks: [{ type: "command", command: "d" }] }]
    };

    it("matches on the event's field and runs an identical handler once", () => {
        const found = runner.matchingHandlers(
            [{ label: "account", config }, { label: "repo", config }],
            "PreToolUse",
            { hook_event_name: "PreToolUse", tool_name: "Bash" }
        );
        expect(found.map((entry) => [entry.label, (entry.handler as { command: string }).command])).toEqual([["account", "a"]]);
    });

    it("ignores a matcher on an event that has none, and matches SessionStart on its source", () => {
        expect(runner.matchingHandlers([{ label: "x", config }], "Stop", { hook_event_name: "Stop" })).toHaveLength(1);
        expect(
            runner.matchingHandlers([{ label: "x", config }], "SessionStart", { hook_event_name: "SessionStart", source: "startup" })
        ).toHaveLength(0);
    });
});

describe("timeoutSeconds (Claude Code's defaults)", () => {
    it("is 600 for a command, 30 for a prompt and on UserPromptSubmit, and short on SessionEnd", () => {
        expect(runner.timeoutSeconds("PreToolUse", { type: "command", command: "a" })).toBe(600);
        expect(runner.timeoutSeconds("Stop", { type: "prompt", prompt: "a" })).toBe(30);
        expect(runner.timeoutSeconds("UserPromptSubmit", { type: "command", command: "a" })).toBe(30);
        expect(runner.timeoutSeconds("SessionEnd", { type: "command", command: "a" })).toBe(2);
        expect(runner.timeoutSeconds("SessionEnd", { type: "command", command: "a", timeout: 600 })).toBe(60);
        expect(runner.timeoutSeconds("PreToolUse", { type: "command", command: "a", timeout: 7 })).toBe(7);
    });
});

describe("promptText", () => {
    it("replaces $ARGUMENTS, reads \\$ as a dollar, and appends the input when there is no placeholder", () => {
        expect(runner.promptText("Check $ARGUMENTS now", '{"a":1}')).toBe('Check {"a":1} now');
        expect(runner.promptText("Costs \\$5", "{}")).toBe("Costs $5\n\n{}");
        expect(runner.promptText("Is it safe?", "{}")).toBe("Is it safe?\n\n{}");
    });
});

describe("runHooks", () => {
    const sources = (config: HooksConfig) => [{ label: "account", config }];

    it("hands the event as JSON to the command and reads its answer", async () => {
        const command = vi.fn(async (_handler: unknown, input: string) => ({
            code: JSON.parse(input).tool_input.command.includes("rm -rf") ? 2 : 0,
            stdout: "",
            stderr: "Destructive command blocked",
            timedOut: false
        }));
        const config: HooksConfig = { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }] };
        const blocked = await runner.runHooks(
            sources(config),
            "PreToolUse",
            { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf /" } },
            { command },
            never
        );
        expect(blocked.outcome).toMatchObject({ blocked: "Destructive command blocked", decision: "deny" });
        const fine = await runner.runHooks(
            sources(config),
            "PreToolUse",
            { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } },
            { command },
            never
        );
        expect(fine.outcome).toMatchObject({ blocked: null, decision: null, ran: 1 });
    });

    it("skips a handler type this place has no executor for, and never runs it", async () => {
        const http = vi.fn(async () => ({ status: 204, body: "" }));
        const run = await runner.runHooks(
            sources({ Stop: [{ hooks: [{ type: "command", command: "x" }, { type: "http", url: "https://example.com/h" }] }] }),
            "Stop",
            { hook_event_name: "Stop" },
            { http },
            never
        );
        expect(run).toMatchObject({ skipped: 1, outcome: { ran: 1, blocked: null } });
        expect(http).toHaveBeenCalledTimes(1);
    });

    it("stops a handler past its timeout and goes ahead with a notice", async () => {
        const command = (_handler: unknown, _input: string, _timeoutMs: number, signal: AbortSignal) =>
            new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
        const run = await runner.runHooks(
            sources({ PreToolUse: [{ hooks: [{ type: "command", command: "sleep 9", timeout: 1 }] }] }),
            "PreToolUse",
            { hook_event_name: "PreToolUse", tool_name: "Bash" },
            { command },
            never
        );
        expect(run.outcome.blocked).toBeNull();
        expect(run.outcome.notices[0]).toContain("it ran past 1 s and was stopped");
    });

    it("asks a prompt hook's model with the input in place of $ARGUMENTS", async () => {
        const prompt = vi.fn(async () => '{"ok": false, "reason": "Not on Fridays"}');
        const run = await runner.runHooks(
            sources({ UserPromptSubmit: [{ hooks: [{ type: "prompt", prompt: "Judge: $ARGUMENTS" }] }] }),
            "UserPromptSubmit",
            { hook_event_name: "UserPromptSubmit", prompt: "deploy" },
            { prompt },
            never
        );
        expect(prompt.mock.calls[0]?.[0]).toBe('Judge: {"hook_event_name":"UserPromptSubmit","prompt":"deploy"}');
        expect(run.outcome.blocked).toBe("Not on Fridays");
    });

    it("throws when the turn itself is stopped", async () => {
        const stop = new AbortController();
        stop.abort(new Error("interrupted"));
        const command = async () => {
            throw new Error("aborted");
        };
        await expect(
            runner.runHooks(
                sources({ Stop: [{ hooks: [{ type: "command", command: "x" }] }] }),
                "Stop",
                { hook_event_name: "Stop" },
                { command },
                stop.signal
            )
        ).rejects.toThrow();
    });
});
