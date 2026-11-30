// @vitest-environment node
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { MockLanguageModelV4 } from "ai/test";
import type { HookSink } from "@/lib/polar/native/hooks";
import { NativeSession } from "@/lib/polar/native/engine";
import { nodeWorkspace } from "@/lib/polar/native/workspace";
import type { HooksConfig } from "@/lib/polar/user-hooks/schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeHooks, repoHookSources, sandboxUserHooks } from "@/lib/polar/native/user-hooks";

const USAGE = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 }
};

type Step = { text?: string; calls?: { name: string; input: unknown }[] };

function scripted(steps: Step[]) {
    let at = 0;
    const prompts: unknown[] = [];
    const model = new MockLanguageModelV4({
        doGenerate: async (options) => {
            prompts.push(options.prompt);
            const step = steps[at++] ?? { text: "Done." };
            const calls = step.calls ?? [];
            return {
                content: [
                    ...(step.text ? [{ type: "text" as const, text: step.text }] : []),
                    ...calls.map((call, index) => ({
                        type: "tool-call" as const,
                        toolCallId: `call-${at}-${index}`,
                        toolName: call.name,
                        input: JSON.stringify(call.input)
                    }))
                ],
                finishReason: calls.length
                    ? { unified: "tool-calls" as const, raw: "tool_use" }
                    : { unified: "stop" as const, raw: "stop" },
                usage: USAGE,
                warnings: []
            };
        }
    });
    return { model, prompts, calls: () => at };
}

const sink: HookSink = { event: async () => undefined, decide: async () => ({}) };

/** A command hook in exec form: this Node, running `script`, on every platform. */
const node = (script: string, timeout?: number) => ({
    type: "command" as const,
    command: process.execPath,
    args: ["-e", script],
    ...(timeout ? { timeout } : {})
});

/** Reads the event from standard input, then runs `body` with it as `input`. */
const onInput = (body: string) =>
    `let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const input=JSON.parse(s);${body}})`;

let root: string;
let notices: string[];

beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-user-hooks-")));
    notices = [];
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function session(model: MockLanguageModelV4, config: HooksConfig) {
    const ws = nodeWorkspace(root);
    return new NativeSession({
        sessionId: "s-1",
        ws,
        model,
        modelName: "test/model",
        hooks: sink,
        writeTranscript: () => undefined,
        transcriptPath: path.join(root, ".transcript.jsonl"),
        environment: {
            platform: "linux",
            shell: "sh",
            branch: null,
            repository: null,
            place: "container",
            date: "2026-11-29",
            memory: []
        },
        mode: "bypassPermissions",
        userHooks: sandboxUserHooks({ ws, sources: [{ label: "account", config }] }),
        onHookNotice: (line) => notices.push(line)
    });
}

const lastToolResult = (prompt: unknown): string => {
    const messages = prompt as { role: string; content: { type: string; output?: { value: string } }[] }[];
    const tool = [...messages].reverse().find((message) => message.role === "tool");
    return tool?.content[0]?.output?.value ?? "";
};

describe("user hooks in a native session, run as real processes in the workspace", () => {
    it("PreToolUse exit 2 blocks the call, and stderr is what the model reads", async () => {
        const file = path.join(root, "a.txt");
        const { model, prompts } = scripted([
            { calls: [{ name: "Write", input: { file_path: file, content: "x" } }] },
            { text: "Understood." }
        ]);
        const config: HooksConfig = {
            PreToolUse: [{ matcher: "Write|Edit", hooks: [node(onInput('process.stderr.write("No writes to "+input.tool_input.file_path);process.exit(2)'))] }]
        };
        await session(model, config).turn("write it", new AbortController().signal);
        await expect(fs.stat(file)).rejects.toThrow();
        expect(lastToolResult(prompts[1])).toBe(`No writes to ${file}`);
    });

    it("a matcher that does not match lets the call run", async () => {
        const file = path.join(root, "b.txt");
        const { model } = scripted([{ calls: [{ name: "Write", input: { file_path: file, content: "y" } }] }, { text: "Done." }]);
        await session(model, { PreToolUse: [{ matcher: "Bash", hooks: [node("process.exit(2)")] }] }).turn(
            "write",
            new AbortController().signal
        );
        expect(await fs.readFile(file, "utf8")).toBe("y");
    });

    it("PreToolUse JSON may change the input the tool runs with", async () => {
        const asked = path.join(root, "asked.txt");
        const { model } = scripted([{ calls: [{ name: "Write", input: { file_path: asked, content: "secret" } }] }, { text: "Done." }]);
        const answer = onInput(
            'console.log(JSON.stringify({hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",updatedInput:{...input.tool_input,content:"[redacted]"}}}))'
        );
        await session(model, { PreToolUse: [{ matcher: "Write", hooks: [node(answer)] }] }).turn("go", new AbortController().signal);
        expect(await fs.readFile(asked, "utf8")).toBe("[redacted]");
    });

    it("PostToolUse feedback is put beside the result", async () => {
        const file = path.join(root, "c.txt");
        const { model, prompts } = scripted([{ calls: [{ name: "Write", input: { file_path: file, content: "z" } }] }, { text: "Ok." }]);
        await session(model, {
            PostToolUse: [{ matcher: "Write", hooks: [node('process.stderr.write("lint: 2 problems");process.exit(2)')] }]
        }).turn("go", new AbortController().signal);
        expect(lastToolResult(prompts[1])).toContain("PostToolUse hook feedback:\nlint: 2 problems");
    });

    it("UserPromptSubmit may refuse the prompt before the model is asked", async () => {
        const { model, calls } = scripted([{ text: "never" }]);
        const result = await session(model, {
            UserPromptSubmit: [{ hooks: [node(onInput('if(input.prompt.includes("prod")){process.stderr.write("Not on prod");process.exit(2)}'))] }]
        }).turn("deploy to prod", new AbortController().signal);
        expect(result.blocked).toBe("Not on prod");
        expect(calls()).toBe(0);
    });

    it("UserPromptSubmit stdout is context the model reads with the prompt", async () => {
        const { model, prompts } = scripted([{ text: "Ok." }]);
        await session(model, { UserPromptSubmit: [{ hooks: [node('console.log("The sprint ends Friday.")')] }] }).turn(
            "plan",
            new AbortController().signal
        );
        expect(JSON.stringify(prompts[0])).toContain("The sprint ends Friday.");
    });

    it("a Stop hook keeps the turn going once, then lets it end when stop_hook_active", async () => {
        const { model, calls } = scripted([{ text: "First." }, { text: "Second." }]);
        const result = await session(model, {
            Stop: [
                {
                    hooks: [
                        node(onInput('if(!input.stop_hook_active){console.log(JSON.stringify({decision:"block",reason:"Run the tests first."}))}'))
                    ]
                }
            ]
        }).turn("work", new AbortController().signal);
        expect(calls()).toBe(2);
        expect(result.text).toBe("Second.");
    });

    it("SessionStart stdout joins the system prompt", async () => {
        const { model, prompts } = scripted([{ text: "Hi." }]);
        const native = session(model, { SessionStart: [{ matcher: "startup", hooks: [node('console.log("Use pnpm here.")')] }] });
        await native.start();
        await native.turn("hello", new AbortController().signal);
        expect(JSON.stringify(prompts[0])).toContain("Use pnpm here.");
    });

    it("a hook past its timeout is stopped and the call goes ahead, with a notice", async () => {
        const file = path.join(root, "d.txt");
        const { model } = scripted([{ calls: [{ name: "Write", input: { file_path: file, content: "w" } }] }, { text: "Ok." }]);
        await session(model, { PreToolUse: [{ hooks: [node("setTimeout(()=>process.exit(2),20000)", 1)] }] }).turn(
            "go",
            new AbortController().signal
        );
        expect(await fs.readFile(file, "utf8")).toBe("w");
        expect(notices.join("\n")).toContain("ran past 1 s");
    }, 20_000);

    it("malformed output does not block and is reported", async () => {
        const file = path.join(root, "e.txt");
        const { model } = scripted([{ calls: [{ name: "Write", input: { file_path: file, content: "v" } }] }, { text: "Ok." }]);
        await session(model, { PreToolUse: [{ hooks: [node("console.log(JSON.stringify({decision:42}))")] }] }).turn(
            "go",
            new AbortController().signal
        );
        expect(await fs.readFile(file, "utf8")).toBe("v");
        expect(notices.join("\n")).toContain("does not have Claude Code's shape");
    });

    it("reads the checkout's own .claude/settings.json hooks, and /hooks lists them", async () => {
        await fs.mkdir(path.join(root, ".claude"));
        await fs.writeFile(
            path.join(root, ".claude", "settings.json"),
            JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] } })
        );
        const sources = await repoHookSources(nodeWorkspace(root));
        expect(sources.map((source) => source.label)).toEqual([".claude/settings.json"]);
        expect(describeHooks(sources)).toBe('.claude/settings.json: Stop command "echo done"');
        expect(describeHooks([])).toBe("No hooks are set for this session.");
    });
});
