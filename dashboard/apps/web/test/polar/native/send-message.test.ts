// @vitest-environment node
/**
 * Claude Code's SendMessage in the native engine: a message to a background
 * subagent that is still running reaches it before its next step (and keeps
 * a turn that was about to end going); one to a finished subagent resumes it
 * in the background with its whole context, its report arriving as a
 * notification. Subagents never get the tool.
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NativeSession, takeInbox } from "@/lib/polar/native/engine";
import { nodeWorkspace } from "@/lib/polar/native/workspace";
import { NATIVE_TOOLS, subagentTools } from "@/lib/polar/native/tools";
import { messageForAgent, sendMessageInput, sendMessageTool } from "@/lib/polar/native/agent-tool";
import type { HookSink } from "@/lib/polar/native/hooks";

const USAGE = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 2, text: 2, reasoning: 0 }
};

type Part = { type: "text"; text: string } | { type: "call"; name: string; input: unknown };

let calls = 0;
function answer(parts: Part[]) {
    calls += 1;
    return {
        content: parts.map((part, index) =>
            part.type === "call"
                ? { type: "tool-call" as const, toolCallId: `c-${calls}-${index}`, toolName: part.name, input: JSON.stringify(part.input) }
                : { type: "text" as const, text: part.text }
        ),
        finishReason: parts.some((part) => part.type === "call") ? { unified: "tool-calls" as const, raw: "tool_use" } : { unified: "stop" as const, raw: "stop" },
        usage: USAGE,
        warnings: []
    };
}

const text = (prompt: unknown) => JSON.stringify(prompt);
const isChild = (prompt: unknown) => text(prompt).includes("concise report of what you found");

const sink: HookSink = { event: async () => undefined, decide: async () => ({}) };

let root: string;
beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-send-message-")));
    calls = 0;
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function session(model: MockLanguageModelV4) {
    return new NativeSession({
        sessionId: "s-1",
        ws: nodeWorkspace(root),
        model,
        modelName: "test/model",
        hooks: sink,
        writeTranscript: () => undefined,
        transcriptPath: path.join(root, ".t.jsonl"),
        environment: { platform: "linux", shell: "sh", branch: null, repository: null, place: "container", date: "2026-11-30", memory: [] },
        mode: "bypassPermissions"
    });
}

const signal = () => new AbortController().signal;
async function until(check: () => boolean) {
    for (let attempt = 0; attempt < 200 && !check(); attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("SendMessage", () => {
    it("is offered to the session and never to a subagent", () => {
        expect(NATIVE_TOOLS.some((tool) => tool.name === "SendMessage")).toBe(true);
        expect(subagentTools("general-purpose").some((tool) => tool.name === "SendMessage")).toBe(false);
        expect(subagentTools("Explore").some((tool) => tool.name === "SendMessage")).toBe(false);
    });

    it("takes Claude Code's input, and reads a structured message as its text", () => {
        expect(sendMessageInput.parse({ to: "abc", message: "hi", summary: "greet" })).toEqual({ to: "abc", message: "hi", summary: "greet" });
        expect(sendMessageInput.parse({ agent_id: "abc", message: { type: "note", body: "x" } })).toMatchObject({ to: "abc", message: '{"type":"note","body":"x"}' });
        expect(sendMessageInput.safeParse({ to: "abc", message: "" }).success).toBe(false);
    });

    it("answers inside a child that it cannot message", async () => {
        const out = await sendMessageTool.run({ to: "x", message: "y" }, {} as never);
        expect(out).toMatchObject({ isError: true });
    });

    it("delivers to a running background agent before its next step", async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const childPrompts: unknown[] = [];
        let agentId = "";
        let parentStep = 0;
        const model = new MockLanguageModelV4({
            doGenerate: async (options) => {
                if (isChild(options.prompt)) {
                    childPrompts.push(options.prompt);
                    if (childPrompts.length === 1) {
                        await gate;
                        return answer([{ type: "call", name: "Glob", input: { pattern: "*" } }]);
                    }
                    return answer([{ type: "text", text: "child report with the extra detail" }]);
                }
                parentStep += 1;
                if (parentStep === 1)
                    return answer([{ type: "call", name: "Agent", input: { description: "slow job", prompt: "work", run_in_background: true } }]);
                if (parentStep === 2) {
                    agentId = /agentId: ([0-9a-f]+)/.exec(text(options.prompt))![1]!;
                    return answer([{ type: "call", name: "SendMessage", input: { to: agentId, message: "ALSO-CHECK-THE-README" } }]);
                }
                return answer([{ type: "text", text: "Sent." }]);
            }
        });
        const native = session(model);
        const result = await native.turn("go", signal());
        expect(result.text).toBe("Sent.");
        release();
        await until(() => !native.backgroundRunning());
        expect(text(childPrompts[1])).toContain("ALSO-CHECK-THE-README");
        expect(text(childPrompts[1])).toContain('from=\\"parent-agent\\"');
        expect(native.idleNotifications()).toContain("child report with the extra detail");
    });

    it("resumes a finished agent in the background with the message, reporting as a notification", async () => {
        let childTurns = 0;
        let agentId = "";
        let parentStep = 0;
        const model = new MockLanguageModelV4({
            doGenerate: async (options) => {
                const prompt = text(options.prompt);
                if (isChild(options.prompt)) {
                    childTurns += 1;
                    return answer([{ type: "text", text: childTurns === 1 ? "first report" : prompt.includes("NOW-THE-TESTS") ? "second report: tests pass" : "?" }]);
                }
                parentStep += 1;
                if (parentStep === 1) return answer([{ type: "call", name: "Agent", input: { description: "look", prompt: "look around" } }]);
                if (parentStep === 2) {
                    agentId = /agentId: ([0-9a-f]+)/.exec(prompt)![1]!;
                    return answer([{ type: "call", name: "SendMessage", input: { to: agentId, message: "NOW-THE-TESTS" } }]);
                }
                return answer([{ type: "text", text: "Asked it." }]);
            }
        });
        const native = session(model);
        await native.turn("go", signal());
        const job = native.state.agents.get(agentId)!;
        await until(() => !job.running);
        expect(job.background).toBe(true);
        expect(job.result).toBe("second report: tests pass");
        expect(native.idleNotifications()).toContain("second report: tests pass");
    });

    it("names the agents there are for an unknown id", async () => {
        const model = new MockLanguageModelV4({
            doGenerate: async (options) => {
                if (calls === 0) return answer([{ type: "call", name: "SendMessage", input: { to: "nobody", message: "hi" } }]);
                return answer([{ type: "text", text: text(options.prompt).includes("No agent with ID nobody") ? "told" : "not told" }]);
            }
        });
        expect((await session(model).turn("go", signal())).text).toBe("told");
    });

    it("reads a job's waiting messages once, in order", () => {
        const job = { inbox: ["one", "two"] };
        expect(takeInbox(job)).toBe([messageForAgent("one"), messageForAgent("two")].join("\n\n"));
        expect(takeInbox(job)).toBeNull();
        expect(takeInbox({})).toBeNull();
    });
});
