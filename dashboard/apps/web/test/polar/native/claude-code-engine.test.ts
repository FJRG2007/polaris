// @vitest-environment node
/**
 * The native engine's harness against Claude Code's: parallel read-only
 * calls in order, the old tool name, background and resumed subagents,
 * reasoning not replayed, cache breakpoints and effort per wire, compaction
 * on a context overflow, checkpoints and /rewind, and the slash commands the
 * agent answers itself.
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NativeSession, conversationText } from "@/lib/polar/native/engine";
import { nodeWorkspace } from "@/lib/polar/native/workspace";
import { runCommand, type CommandHost } from "@/lib/polar/native/commands";
import { replayTranscript } from "@/lib/polar/native/resume";
import type { HookSink } from "@/lib/polar/native/hooks";
import { decodeClaudeLine } from "@/lib/agents/transcript-decoders";

const USAGE = {
    inputTokens: { total: 100, noCache: 60, cacheRead: 40, cacheWrite: 0 },
    outputTokens: { total: 7, text: 5, reasoning: 2 }
};

type Part =
    | { type: "text"; text: string }
    | { type: "reasoning"; text: string }
    | { type: "call"; name: string; input: unknown };
type Step = Part[] | ((options: { prompt: unknown }) => Part[]) | Error;

/** A model that answers a script, one step per call, recording each call. */
function scripted(steps: Step[], headers: Record<string, string> = {}) {
    let at = 0;
    const calls: { prompt: unknown; providerOptions: unknown }[] = [];
    const model = new MockLanguageModelV4({
        doGenerate: async (options) => {
            calls.push({ prompt: options.prompt, providerOptions: options.providerOptions });
            const step = steps[at++] ?? [{ type: "text", text: "Done." }];
            if (step instanceof Error) throw step;
            const parts = typeof step === "function" ? step(options) : step;
            const toolCalls = parts.filter((part) => part.type === "call");
            return {
                content: parts.map((part, index) =>
                    part.type === "call"
                        ? {
                              type: "tool-call" as const,
                              toolCallId: `c-${at}-${index}`,
                              toolName: part.name,
                              input: JSON.stringify(part.input)
                          }
                        : part.type === "reasoning"
                          ? { type: "reasoning" as const, text: part.text }
                          : { type: "text" as const, text: part.text }
                ),
                finishReason: toolCalls.length
                    ? { unified: "tool-calls" as const, raw: "tool_use" }
                    : { unified: "stop" as const, raw: "stop" },
                usage: USAGE,
                response: { headers },
                warnings: []
            };
        }
    });
    return { model, calls };
}

const sink: HookSink = {
    event: async () => undefined,
    decide: async () => ({
        hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } }
    })
};

let root: string;
let lines: string[];
beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-cc-engine-")));
    lines = [];
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function session(
    model: MockLanguageModelV4,
    extra: Partial<ConstructorParameters<typeof NativeSession>[0]> = {}
) {
    return new NativeSession({
        sessionId: "s-1",
        ws: nodeWorkspace(root),
        model,
        modelName: "test/model",
        hooks: sink,
        writeTranscript: (line) => lines.push(line),
        transcriptPath: path.join(root, ".t.jsonl"),
        environment: {
            platform: "linux",
            shell: "sh",
            branch: null,
            repository: null,
            place: "container",
            date: "2026-11-30",
            memory: []
        },
        mode: "bypassPermissions",
        ...extra
    });
}

const signal = () => new AbortController().signal;
const promptText = (prompt: unknown) => JSON.stringify(prompt);

describe("tool calls", () => {
    it("runs read-only calls side by side and keeps the results in the order the calls came", async () => {
        await fs.writeFile(path.join(root, "a.txt"), "AAA");
        await fs.writeFile(path.join(root, "b.txt"), "BBB");
        const { model, calls } = scripted([
            [
                { type: "call", name: "Read", input: { file_path: path.join(root, "a.txt") } },
                {
                    type: "call",
                    name: "Write",
                    input: { file_path: path.join(root, "c.txt"), content: "CCC" }
                },
                { type: "call", name: "Read", input: { file_path: path.join(root, "b.txt") } },
                { type: "call", name: "Glob", input: { pattern: "*.txt" } }
            ],
            [{ type: "text", text: "ok" }]
        ]);
        await session(model).turn("go", signal());
        const second = calls[1]!.prompt as {
            role: string;
            content: { type: string; output?: { value: string } }[];
        }[];
        const results = second
            .find((message) => message.role === "tool")!
            .content.map((part) => part.output?.value ?? "");
        expect(results[0]).toContain("AAA");
        expect(results[1]).toContain("Created");
        expect(results[2]).toContain("BBB");
        expect(results[3]).toContain("c.txt");
    });

    it("takes Task as Agent's old name, and names the tools there are for one that is not", async () => {
        const { model, calls } = scripted([
            [{ type: "call", name: "Nope", input: {} }],
            [{ type: "call", name: "Task", input: { description: "look", prompt: "say hi" } }],
            [{ type: "text", text: "hi from the child" }],
            [{ type: "text", text: "Done." }]
        ]);
        await session(model).turn("go", signal());
        expect(promptText(calls[1]!.prompt)).toContain("No such tool: Nope. The tools are: Read");
        expect(promptText(calls[3]!.prompt)).toContain("hi from the child");
        expect(promptText(calls[3]!.prompt)).toContain("agentId:");
    });
});

describe("subagents", () => {
    it("runs one in the background, reports it when it finishes, and keeps it to resume", async () => {
        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let parentCalls = 0;
        const answer = (parts: Part[]) => ({
            content: parts.map((part, index) =>
                part.type === "call"
                    ? {
                          type: "tool-call" as const,
                          toolCallId: `p-${parentCalls}-${index}`,
                          toolName: part.name,
                          input: JSON.stringify(part.input)
                      }
                    : { type: "text" as const, text: (part as { text: string }).text }
            ),
            finishReason: parts.some((part) => part.type === "call")
                ? { unified: "tool-calls" as const, raw: "tool_use" }
                : { unified: "stop" as const, raw: "stop" },
            usage: USAGE,
            warnings: []
        });
        const model = new MockLanguageModelV4({
            doGenerate: async (options) => {
                // The child's brief ends with the report instruction.
                if (promptText(options.prompt).includes("concise report of what you found")) {
                    await gate;
                    return answer([{ type: "text", text: "child report" }]);
                }
                parentCalls += 1;
                return parentCalls === 1
                    ? answer([
                          {
                              type: "call",
                              name: "Agent",
                              input: {
                                  description: "slow job",
                                  prompt: "work",
                                  run_in_background: true
                              }
                          }
                      ])
                    : answer([{ type: "text", text: "Started it." }]);
            }
        });
        const native = session(model);
        const result = await native.turn("go", signal());
        expect(result.text).toBe("Started it.");
        expect(native.backgroundRunning()).toBe(true);
        release();
        for (let attempt = 0; attempt < 100 && native.backgroundRunning(); attempt++)
            await new Promise((resolve) => setTimeout(resolve, 20));
        const note = native.idleNotifications();
        expect(note).toContain('The background agent "slow job"');
        expect(note).toContain("child report");
        expect(native.idleNotifications()).toBeNull();
        const id = [...native.state.agents.keys()][0]!;
        expect(native.state.agents.get(id)?.session).toBeTruthy();
    });
});

describe("what is sent to the model", () => {
    it("keeps this turn's reasoning between tool calls and drops the earlier turns'", async () => {
        const { model, calls } = scripted([
            [
                { type: "reasoning", text: "FIRST-THOUGHT" },
                { type: "text", text: "one" }
            ],
            [
                { type: "reasoning", text: "SECOND-THOUGHT" },
                { type: "call", name: "Glob", input: { pattern: "*" } }
            ],
            [{ type: "text", text: "two" }]
        ]);
        const native = session(model);
        await native.turn("first", signal());
        await native.turn("second", signal());
        expect(promptText(calls[1]!.prompt)).not.toContain("FIRST-THOUGHT");
        expect(promptText(calls[2]!.prompt)).toContain("SECOND-THOUGHT");
        expect(promptText(calls[2]!.prompt)).not.toContain("FIRST-THOUGHT");
    });

    it("on the Anthropic wire marks the system prompt and the newest message for the cache, and sends the effort", async () => {
        const { model, calls } = scripted([[{ type: "text", text: "ok" }]]);
        const native = session(model, { wire: "anthropic", effort: "high" });
        await native.turn("hello", signal());
        const prompt = calls[0]!.prompt as { role: string; providerOptions?: unknown }[];
        expect(prompt[0]).toMatchObject({
            role: "system",
            providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } }
        });
        expect(prompt.at(-1)!.providerOptions).toEqual({
            anthropic: { cacheControl: { type: "ephemeral" } }
        });
        expect(calls[0]!.providerOptions).toEqual({ anthropic: { effort: "high" } });
        native.setEffort("low");
        await native.turn("again", signal());
        expect(calls[1]!.providerOptions).toEqual({ anthropic: { effort: "low" } });
    });

    it("on the OpenAI-compatible wire sends no cache markers and the effort as reasoning_effort", async () => {
        const { model, calls } = scripted([[{ type: "text", text: "ok" }]]);
        await session(model, { wire: "openai-compatible", effort: "medium" }).turn(
            "hello",
            signal()
        );
        expect(promptText(calls[0]!.prompt)).not.toContain("cacheControl");
        expect(calls[0]!.providerOptions).toEqual({ polaris: { reasoningEffort: "medium" } });
    });

    it("compacts and tries again once when the provider says the conversation is too long", async () => {
        const { model, calls } = scripted([
            [{ type: "text", text: "first answer" }],
            new Error("prompt is too long: 250000 tokens > 200000 maximum"),
            [{ type: "text", text: "SUMMARY OF WORK" }],
            [{ type: "text", text: "after compaction" }]
        ]);
        const native = session(model);
        await native.turn("first", signal());
        const result = await native.turn("second", signal());
        expect(result.text).toBe("after compaction");
        expect(promptText(calls[3]!.prompt)).toContain("SUMMARY OF WORK");
        expect(native.usage.cachedInputTokens).toBeGreaterThan(0);
    });

    it("compacts by tokens once a known window is mostly full", async () => {
        const { model, calls } = scripted([
            [{ type: "text", text: "one" }],
            [{ type: "text", text: "SUMMARY" }],
            [{ type: "text", text: "two" }]
        ]);
        const native = session(model, { contextWindow: 110 });
        await native.turn("first", signal());
        await native.turn("second", signal());
        expect(promptText(calls[1]!.prompt)).toContain("Summarize this conversation");
    });

    it("learns the window from the answer, so a routed model is compacted in time too", async () => {
        const { model, calls } = scripted(
            [
                [{ type: "text", text: "one" }],
                [{ type: "text", text: "side" }],
                [{ type: "text", text: "SUMMARY" }]
            ],
            { "x-context-window": "110" }
        );
        const native = session(model, { contextWindow: null });
        await native.turn("first", signal());
        expect(native.contextLimit()).toBe(110);
        await native.btw("what was that?", signal());
        await native.turn("second", signal());
        expect(promptText(calls[2]!.prompt)).toContain("Summarize this conversation");
    });
});

describe("checkpoints", () => {
    it("rewinds the files a turn wrote and the conversation to before its prompt", async () => {
        const target = path.join(root, "notes.md");
        await fs.writeFile(target, "original");
        const { model } = scripted([
            [{ type: "call", name: "Read", input: { file_path: target } }],
            [{ type: "call", name: "Write", input: { file_path: target, content: "changed" } }],
            [
                {
                    type: "call",
                    name: "Write",
                    input: { file_path: path.join(root, "new.md"), content: "made" }
                }
            ],
            [{ type: "text", text: "done" }]
        ]);
        const native = session(model);
        await native.turn("change the notes", signal());
        expect(await fs.readFile(target, "utf8")).toBe("changed");
        expect(native.rewindPoints()).toEqual([
            expect.objectContaining({ index: 0, prompt: "change the notes", files: 2 })
        ]);
        const result = await native.rewind(0, { code: true, conversation: true });
        expect(result.restored.sort()).toEqual([path.join(root, "new.md"), target].sort());
        expect(await fs.readFile(target, "utf8")).toBe("original");
        await expect(fs.stat(path.join(root, "new.md"))).rejects.toThrow();
        expect(native.history()).toHaveLength(0);
        // A resume reads from the rewind's boundary on.
        expect(replayTranscript(lines.join("\n")).length).toBeLessThanOrEqual(1);
    });
});

function host(native: NativeSession, extra: Partial<CommandHost> = {}): CommandHost {
    return {
        session: native,
        ws: nodeWorkspace(root),
        conversationId: "conv-1",
        transcriptPath: path.join(root, ".t.jsonl"),
        memory: [],
        skills: [
            { name: "pdf", description: "Read PDFs", dir: root, file: path.join(root, "SKILL.md") }
        ],
        commands: [],
        outputStyles: [
            { name: "default", description: "Default", prompt: "" },
            { name: "explanatory", description: "Explains", prompt: "EXPLAIN-STYLE" }
        ],
        mcpServers: [{ name: "github", tools: 12 }],
        hooks: () => "No hooks are set for this session.",
        setModel: (id) =>
            id === "bad" ? "that is not a model id" : (native.setModel(native as never, id), null),
        setOutputStyle: (style) => native.setOutputStyle(style),
        outputStyle: () => "default",
        conversations: async () => [{ id: "old-1", at: 0, first: "fix the bug" }],
        resume: async () => null,
        has: async () => true,
        ...extra
    };
}

describe("slash commands the agent answers itself", () => {
    it("reports usage, status, permissions, agents, MCP servers and help, and records each for the history", async () => {
        const { model } = scripted([[{ type: "text", text: "ok" }]]);
        const native = session(model);
        await native.turn("hi", signal());
        const run = async (line: string) => {
            const outcome = await runCommand(line, host(native), signal());
            return outcome?.kind === "done" ? outcome.text : "";
        };
        expect(await run("/cost")).toContain("Input tokens: 100 (40 read from the cache)");
        expect(await run("/status")).toContain("Permission mode: bypassPermissions");
        expect(await run("/permissions")).toContain("Always allowed this session");
        expect(await run("/agents")).toContain("Explore");
        expect(await run("/mcp")).toContain("github: connected, 12 tools");
        expect(await run("/help")).toContain("/rewind [n] [code|conversation|both]");
        expect(await run("/context")).toContain("Messages:");
        expect(await run("/todos")).toContain("Task list:");
        expect(await run("/doctor")).toContain("ok      rg");
        expect(await run("/resume")).toContain("old-1");
        // The history shows the command and its answer; a resume never replays them.
        const rows = lines.flatMap(decodeClaudeLine);
        expect(rows.some((row) => row.body.includes("/cost"))).toBe(true);
        expect(rows.some((row) => row.body.includes("Input tokens"))).toBe(true);
        expect(JSON.stringify(replayTranscript(lines.join("\n")))).not.toContain("Input tokens");
        expect(await runCommand("/tmp is full", host(native), signal())).toBeNull();
    });

    it("sets the effort, the mode, the output style, and an added folder", async () => {
        const { model, calls } = scripted([[{ type: "text", text: "ok" }]]);
        const native = session(model, { mode: "default" });
        await runCommand("/effort xhigh", host(native), signal());
        expect(native.currentEffort).toBe("xhigh");
        expect(
            ((await runCommand("/effort turbo", host(native), signal())) as { text: string }).text
        ).toContain("not an effort level");
        await runCommand("/config mode=acceptEdits", host(native), signal());
        expect(native.state.mode).toBe("acceptEdits");
        await runCommand("/output-style explanatory", host(native), signal());
        const other = await fs.mkdtemp(path.join(os.tmpdir(), "polar-cc-added-"));
        await runCommand(`/add-dir ${other}`, host(native), signal());
        expect(native.state.dirs).toContain(other);
        const plan = await runCommand("/plan design the cache", host(native), signal());
        expect(plan).toEqual({ kind: "prompt", text: "design the cache" });
        expect(native.state.mode).toBe("plan");
        await native.turn("x", signal());
        expect(promptText(calls[0]!.prompt)).toContain("EXPLAIN-STYLE");
        expect(promptText(calls[0]!.prompt)).toContain("Plan mode is active");
        await fs.rm(other, { recursive: true, force: true });
    });

    it("/btw answers from the conversation without joining it, /clear empties it, /compact passes its focus", async () => {
        const { model, calls } = scripted([
            [{ type: "text", text: "first answer" }],
            [{ type: "text", text: "SIDE ANSWER" }],
            [{ type: "text", text: "summary" }]
        ]);
        const native = session(model);
        await native.turn("remember 42", signal());
        const before = native.history().length;
        expect(await runCommand("/btw what number?", host(native), signal())).toEqual({
            kind: "done",
            text: "SIDE ANSWER"
        });
        expect(promptText(calls[1]!.prompt)).toContain("remember 42");
        expect(native.history()).toHaveLength(before);
        await runCommand("/compact keep the number", host(native), signal());
        expect(promptText(calls[2]!.prompt)).toContain("Focus the summary on: keep the number");
        await runCommand("/clear", host(native), signal());
        expect(native.history()).toHaveLength(0);
    });

    it("turns /init, /review and a skill into prompts, exports, and refuses to overwrite an export", async () => {
        const { model } = scripted([[{ type: "text", text: "ok" }]]);
        const native = session(model);
        await native.turn("hello there", signal());
        expect(
            ((await runCommand("/init", host(native), signal())) as { text: string }).text
        ).toContain("AGENTS.md");
        expect(
            ((await runCommand("/review 123", host(native), signal())) as { text: string }).text
        ).toContain("Review this: 123");
        expect(
            ((await runCommand("/pdf report.pdf", host(native), signal())) as { text: string }).text
        ).toContain('Load the skill "pdf"');
        await runCommand("/export out.txt", host(native), signal());
        expect(await fs.readFile(path.join(root, "out.txt"), "utf8")).toContain("> hello there");
        expect(
            ((await runCommand("/export out.txt", host(native), signal())) as { text: string }).text
        ).toContain("already exists");
        expect(
            (
                (await runCommand("/export ../../escape.txt", host(native), signal())) as {
                    text: string;
                }
            ).text
        ).toContain("outside the folders");
        expect(conversationText(native.history())).toContain("ok");
        expect(await runCommand("/exit", host(native), signal())).toEqual({ kind: "exit" });
    });

    it("/rewind lists the checkpoints and goes back to one", async () => {
        const target = path.join(root, "f.txt");
        const { model } = scripted([
            [{ type: "call", name: "Write", input: { file_path: target, content: "v1" } }],
            [{ type: "text", text: "made" }]
        ]);
        const native = session(model);
        await native.turn("make f", signal());
        expect(
            ((await runCommand("/rewind", host(native), signal())) as { text: string }).text
        ).toContain("1. ");
        const back = (await runCommand("/rewind 1 code", host(native), signal())) as {
            text: string;
        };
        expect(back.text).toContain(`Restored: ${target}`);
        await expect(fs.stat(target)).rejects.toThrow();
        expect(native.history().length).toBeGreaterThan(0);
        expect(
            ((await runCommand("/rewind 9", host(native), signal())) as { text: string }).text
        ).toContain("no checkpoint 9");
    });
});
