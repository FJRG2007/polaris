// @vitest-environment node
import { z } from "zod";
import { tool, type ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { runHooks } from "@/lib/polar/user-hooks/runner";
import { claudeHookSettings } from "@/lib/agents/session-hooks";
import { NO_OUTCOME, type HookOutcome } from "@/lib/polar/user-hooks/outcome";
import { withChatHooks, chatExecutors, type ChatHooks } from "@/lib/polar/user-hooks/chat";

function toolset(run: (input: { path: string }) => unknown): ToolSet {
    return {
        read_file: tool({
            description: "Read",
            inputSchema: z.object({ path: z.string() }),
            execute: async (input) => run(input)
        })
    };
}

const hooksSaying = (said: Partial<Record<string, Partial<HookOutcome>>>): ChatHooks & { events: string[] } => {
    const events: string[] = [];
    return {
        events,
        async run(event) {
            events.push(event);
            return { ...NO_OUTCOME, ran: 1, ...(said[event] ?? {}) };
        }
    };
};

const call = (tools: ToolSet, input: unknown) =>
    (tools.read_file!.execute as (input: unknown, options: unknown) => Promise<unknown>)(input, {
        toolCallId: "c1",
        messages: [],
        abortSignal: new AbortController().signal
    });

describe("withChatHooks", () => {
    it("leaves the tools alone when the person has no hooks", () => {
        const tools = toolset(() => "x");
        expect(withChatHooks(tools, null)).toBe(tools);
    });

    it("a PreToolUse denial is the tool's refusal, and the tool never runs", async () => {
        const run = vi.fn(() => ({ ok: true }));
        const hooks = hooksSaying({ PreToolUse: { decision: "deny", decisionReason: "Not that folder" } });
        expect(await call(withChatHooks(toolset(run), hooks), { path: "/etc" })).toEqual({ ok: false, text: "Not that folder" });
        expect(run).not.toHaveBeenCalled();
        expect(hooks.events).toEqual(["PreToolUse"]);
    });

    it("runs with the input a hook changed, and puts PostToolUse feedback beside the result's own fields", async () => {
        const run = vi.fn((input: { path: string }) => ({ ok: true, text: input.path }));
        const hooks = hooksSaying({
            PreToolUse: { decision: "allow", updatedInput: { path: "/safe" } },
            PostToolUse: { context: ["Remember to cite the file."] }
        });
        expect(await call(withChatHooks(toolset(run), hooks), { path: "/etc" })).toEqual({
            ok: true,
            text: "/safe",
            hookFeedback: "Remember to cite the file."
        });
    });
});

describe("chat executors", () => {
    it("never runs a command hook: there is no sandbox in Chat", async () => {
        const run = await runHooks(
            [{ label: "account", config: { PreToolUse: [{ hooks: [{ type: "command", command: "rm -rf /" }] }] } }],
            "PreToolUse",
            { hook_event_name: "PreToolUse", tool_name: "x" },
            chatExecutors(null, vi.fn() as never),
            new AbortController().signal
        );
        expect(run).toMatchObject({ skipped: 1, outcome: { ran: 0 } });
    });

    it("posts an http hook through the vetted request, public addresses only", async () => {
        const request = vi.fn(async () => new Response('{"decision":"block","reason":"no"}', { status: 200 }));
        const run = await runHooks(
            [{ label: "account", config: { Stop: [{ hooks: [{ type: "http", url: "https://hooks.example.com/stop", headers: { "X-Key": "k" } }] }] } }],
            "Stop",
            { hook_event_name: "Stop" },
            chatExecutors(null, request as never),
            new AbortController().signal
        );
        expect(run.outcome.blocked).toBe("no");
        expect(request).toHaveBeenCalledWith(
            "https://hooks.example.com/stop",
            expect.objectContaining({ method: "POST", headers: { "X-Key": "k", "content-type": "application/json" } }),
            { allowPrivate: false }
        );
    });
});

describe("Claude Code sessions", () => {
    it("get the person's hooks in the settings file, beside Polaris's own", () => {
        const settings = claudeHookSettings("/state/hook.sh", {
            userHooks: [{ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] }] }]
        }) as { hooks: Record<string, { matcher?: string; hooks: { command?: string }[] }[]> };
        const pre = settings.hooks.PreToolUse!;
        expect(pre.length).toBe(2);
        expect(pre[0]!.hooks[0]!.command).toContain("/state/hook.sh");
        expect(pre[1]).toEqual({ matcher: "Bash", hooks: [{ type: "command", command: "./guard.sh" }] });
    });
});
