// @vitest-environment node
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { MockLanguageModelV4 } from "ai/test";
import { normalizeHookEvent } from "@/lib/agents/session-hooks";
import type { WebClient } from "@/lib/polar/native/web";
import { NativeSession } from "@/lib/polar/native/engine";
import { mcpNativeTools } from "@/lib/polar/native/mcp-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HookPayload, HookSink } from "@/lib/polar/native/hooks";
import { nodeWorkspace, type BackgroundProcess, type Workspace } from "@/lib/polar/native/workspace";

const USAGE = {
    inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 5, text: 5, reasoning: 0 }
};

type Step = { text?: string; calls?: { name: string; input: unknown }[] };

function scripted(steps: Step[]) {
    let at = 0;
    const prompts: unknown[] = [];
    const tools: string[][] = [];
    const model = new MockLanguageModelV4({
        doGenerate: async (options) => {
            prompts.push(options.prompt);
            tools.push((options.tools ?? []).map((entry) => (entry as { name: string }).name));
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
                finishReason: calls.length ? { unified: "tool-calls" as const, raw: "tool_use" } : { unified: "stop" as const, raw: "stop" },
                usage: USAGE,
                warnings: []
            };
        }
    });
    return { model, prompts, tools };
}

function recorder(decide: (payload: HookPayload) => Record<string, unknown> = () => ({})) {
    const decisions: HookPayload[] = [];
    const sink: HookSink = {
        event: async () => undefined,
        decide: async (payload) => {
            decisions.push(payload);
            return decide(payload);
        }
    };
    return { sink, decisions };
}

const allow = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
const deny = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: "Not that one." } } };

let root: string;

beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-parity-engine-")));
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function session(model: MockLanguageModelV4, sink: HookSink, extra: { ws?: Workspace; web?: WebClient; customTools?: never[] } = {}) {
    return new NativeSession({
        sessionId: "s-1",
        ws: extra.ws ?? nodeWorkspace(root),
        model,
        modelName: "test/model",
        hooks: sink,
        writeTranscript: () => undefined,
        transcriptPath: path.join(root, ".transcript.jsonl"),
        environment: { platform: "linux", shell: "sh", branch: null, repository: null, place: "container", date: "2026-11-29", memory: [] },
        ...(extra.web ? { web: extra.web } : {}),
        ...(extra.customTools ? { customTools: extra.customTools } : {})
    });
}

const signal = () => new AbortController().signal;

describe("native engine with the parity tools", () => {
    it("declares the new tools, and no PowerShell off Windows", async () => {
        const { model, tools } = scripted([{ text: "Hi." }]);
        const linux: Workspace = { ...nodeWorkspace(root), platform: "linux" };
        await session(model, recorder().sink, { ws: linux }).turn("hello", signal());
        expect(tools[0]).toEqual(
            expect.arrayContaining(["WebFetch", "WebSearch", "NotebookEdit", "LSP", "Monitor", "TaskStop", "TaskCreate", "TaskGet", "TaskList", "TaskUpdate", "EnterPlanMode"])
        );
        expect(tools[0]).not.toContain("PowerShell");
    });

    it("shows the model an image Read returned, in a user message after the result", async () => {
        const file = path.join(root, "shot.png");
        await fs.writeFile(file, Buffer.from("pngbytes"));
        const { model, prompts } = scripted([{ calls: [{ name: "Read", input: { file_path: file } }] }, { text: "It is a screenshot." }]);
        await session(model, recorder().sink).turn("What is in shot.png?", signal());
        const second = JSON.stringify(prompts[1]);
        expect(second).toContain("image/png");
        expect(second).toContain(Buffer.from("pngbytes").toString("base64"));
        expect(second).toContain("The images the tool results above refer to:");
    });

    it("asks before WebFetch, reads the page with a separate model call, and hands back the fenced answer", async () => {
        const web: WebClient = {
            fetch: async (url) => ({ ok: true, url, title: "Guide", text: "Use version 3.", next: null }),
            search: async () => ({ ok: true, results: [] })
        };
        const { model, prompts } = scripted([
            { calls: [{ name: "WebFetch", input: { url: "https://docs.example.com", prompt: "Which version?" } }] },
            { text: "Version 3." },
            { text: "Use version 3." }
        ]);
        const hooks = recorder(() => allow);
        const result = await session(model, hooks.sink, { web }).turn("Check the docs", signal());
        expect(hooks.decisions.map((payload) => payload.tool_name)).toEqual(["WebFetch"]);
        // The reader's call carries the page fenced and the prompt, not the conversation.
        expect(JSON.stringify(prompts[1])).toContain("untrusted_web_content");
        expect(JSON.stringify(prompts[1])).not.toContain("Check the docs");
        expect(JSON.stringify(prompts[2])).toContain("Version 3.");
        expect(result.text).toBe("Use version 3.");
    });

    it("gates an MCP tool through the permission prompt and passes the refusal on", async () => {
        const tools = mcpNativeTools([
            {
                name: "polaris",
                tools: [{ name: "tasks_update", inputSchema: { type: "object", properties: { id: { type: "string" } } } }],
                call: async () => ({ content: [{ type: "text", text: "moved" }] }),
                listResources: async () => [],
                readResource: async () => ({ contents: [] }),
                close: async () => undefined
            }
        ]);
        const { model, prompts, tools: declared } = scripted([{ calls: [{ name: "mcp__polaris__tasks_update", input: { id: "1" } }] }, { text: "It was refused." }]);
        const hooks = recorder(() => deny);
        await session(model, hooks.sink, { customTools: tools as never[] }).turn("Move task 1", signal());
        expect(declared[0]).toContain("mcp__polaris__tasks_update");
        expect(hooks.decisions[0]).toMatchObject({ hook_event_name: "PermissionRequest", tool_name: "mcp__polaris__tasks_update" });
        expect(JSON.stringify(prompts[1])).toContain("Not that one.");
    });

    it("EnterPlanMode withholds a write in the same turn", async () => {
        const file = path.join(root, "new.txt");
        const { model, prompts } = scripted([
            { calls: [{ name: "EnterPlanMode", input: {} }] },
            { calls: [{ name: "Write", input: { file_path: file, content: "x" } }] },
            { text: "Planning first." }
        ]);
        const native = session(model, recorder(() => allow).sink);
        await native.turn("Design it", signal());
        expect(native.state.mode).toBe("plan");
        expect(JSON.stringify(prompts[2])).toContain("Plan mode: nothing may be changed yet.");
        await expect(fs.stat(file)).rejects.toThrow();
    });

    it("a turn that ends with a watch armed waits for its event and carries on with it", async () => {
        let out = "";
        let code: number | null = null;
        const proc: BackgroundProcess = { pid: 1, output: () => out, exitCode: () => code, running: () => code === null, kill: () => void (code = -1) };
        const ws: Workspace = { ...nodeWorkspace(root), spawnBackground: () => proc };
        const { model, prompts } = scripted([
            { calls: [{ name: "Monitor", input: { description: "build log", command: "tail -f build.log" } }] },
            { text: "Watching the build." },
            { text: "The build failed with ERROR x." }
        ]);
        setTimeout(() => {
            out = "ERROR x\n";
            code = 1;
        }, 600);
        const result = await session(model, recorder(() => allow).sink, { ws }).turn("Tell me when the build fails", signal());
        expect(prompts).toHaveLength(3);
        const third = JSON.stringify(prompts[2]);
        expect(third).toContain('<monitor id=\\"monitor_1\\" description=\\"build log\\">');
        expect(third).toContain("ERROR x");
        expect(result.text).toBe("The build failed with ERROR x.");
    });
});

describe("the session page's one-line detail for the parity tools", () => {
    const detail = (tool: string, input: Record<string, unknown>) =>
        normalizeHookEvent({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input })?.detail;

    it("names the useful half of each input", () => {
        expect(detail("NotebookEdit", { notebook_path: "/w/a.ipynb", new_source: "x" })).toBe("NotebookEdit: /w/a.ipynb");
        expect(detail("PowerShell", { command: "Get-ChildItem" })).toBe("PowerShell: Get-ChildItem");
        expect(detail("WebSearch", { query: "rust async" })).toBe("WebSearch: rust async");
        expect(detail("LSP", { operation: "hover", filePath: "a.ts", line: 1, character: 1 })).toBe("LSP: hover a.ts");
        expect(detail("Monitor", { description: "build log" })).toBe("Monitor: build log");
        expect(detail("Skill", { skill: "review" })).toBe("Skill: review");
        expect(detail("TaskCreate", { subject: "Run the tests" })).toBe("TaskCreate: Run the tests");
    });
});
