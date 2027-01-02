import { StdioPipe } from "./stdio-pipe";
import type * as core from "@polaris/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexRpcError } from "@/lib/agents/codex/rpc";
import { codexFailureOf, FAILURE_SENTENCES, isMissingThread } from "@/lib/agents/codex/failure";
import { CodexNormalizer } from "@/lib/agents/codex/normalize";
import type { HistoryRow } from "@/lib/agents/transcript-decoders";
import type { PermissionStatus } from "@/lib/agents/session-permissions";
import { chatAvailable, usesAcp, usesAppServer } from "@/lib/agents/acp/providers";
import {
    CODEX_APP_SERVER_ARGV,
    decisionFor,
    hasAppServer,
    mcpAskAnswer,
    mcpAskPrompt,
    MODE_SETTINGS,
    readMcpAsk
} from "@/lib/agents/codex/protocol";
import {
    CodexAppServerMissing,
    CodexSessionDriver,
    type CodexDriverDeps
} from "@/lib/agents/codex/session-driver";

const NEW_HELP =
    "Usage: codex app-server [OPTIONS] [COMMAND]\n\nCommands:\n  generate-json-schema\n";
const OLD_HELP =
    "Codex CLI\n\nUsage: codex [OPTIONS] [PROMPT]\n       codex [OPTIONS] <COMMAND> [ARGS]\n";

const pipes: StdioPipe[] = [];
afterEach(() => {
    for (const pipe of pipes.splice(0)) pipe.stop();
});

function harness(
    options: {
        vendorSessionId?: string | null;
        mode?: core.SessionPermissionMode | null;
        picked?: { model: string | null; fast: boolean };
        answer?: PermissionStatus;
        help?: string | null;
        resumeRefused?: CodexDriverDeps["resumeRefused"];
        env?: Record<string, string>;
        timeouts?: CodexDriverDeps["timeouts"];
    } = {}
) {
    const pipe = new StdioPipe(options.env);
    pipes.push(pipe);
    const rows: HistoryRow[] = [];
    const events: { kind: string; detail: string; subject: string }[] = [];
    const asked: { tool: string; detail: string }[] = [];
    const vendorIds: string[] = [];
    const started: (readonly string[])[] = [];
    const drafts: (readonly [string, string] | "end")[] = [];
    const ended: string[] = [];
    const failures: string[] = [];
    const deps: CodexDriverDeps = {
        session: async () => ({
            workdir: "/work",
            vendorSessionId: options.vendorSessionId ?? null,
            mode: options.mode === undefined ? "full" : options.mode,
            ...options.picked
        }),
        help: async () => (options.help === undefined ? NEW_HELP : options.help),
        resumeRefused: options.resumeRefused,
        timeouts: options.timeouts,
        start: async (_id, argv) => {
            started.push(argv);
        },
        pipe: async () => pipe,
        storeRows: async (_id, stored) => {
            rows.push(...stored);
        },
        recordEvents: async (_id, recorded) => {
            events.push(...recorded);
        },
        recordVendorId: async (_id, id) => {
            vendorIds.push(id);
        },
        ask: async (_id, prompt) => {
            asked.push(prompt);
            return options.answer ?? "allow";
        },
        turnEnded: async (id) => {
            ended.push(id);
        },
        turnFailed: async (_id, message) => {
            failures.push(message);
        },
        touch: () => undefined,
        drafts: () => ({
            set: (id, text) => drafts.push([id, text]),
            end: () => drafts.push("end")
        }),
        log: () => undefined,
        pipeOptions: { minPollMs: 5, maxPollMs: 20 },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 10)))
    };
    const driver = new CodexSessionDriver("session-1", deps);
    return { driver, pipe, rows, events, asked, vendorIds, started, drafts, ended, failures };
}

async function until(check: () => boolean, ms = 8_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("timed out");
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}

const methods = (pipe: StdioPipe) => pipe.received().map((frame) => frame.method ?? null);

describe("Codex app-server: what is pure", () => {
    it("tells a Codex with app-server from one without", () => {
        expect(hasAppServer(NEW_HELP)).toBe(true);
        expect(hasAppServer(OLD_HELP)).toBe(false);
        expect(hasAppServer(null)).toBe(false);
    });

    it("turns an answer into one of the documented decisions", () => {
        expect(decisionFor("allow", undefined)).toBe("accept");
        expect(decisionFor("always", undefined)).toBe("acceptForSession");
        expect(decisionFor("always", ["accept", "decline", "cancel"])).toBe("accept");
        expect(decisionFor("deny", undefined)).toBe("decline");
        expect(decisionFor("pending", undefined)).toBe("cancel");
        expect(decisionFor("expired", undefined)).toBe("cancel");
        expect(decisionFor("allow", ["decline", "cancel"])).toBe("cancel");
    });

    it("asks before a tool server's tool, and answers in the form's own words", () => {
        const params = {
            threadId: "thr",
            turnId: null,
            serverName: "polaris",
            mode: "form",
            message: "Allow this?",
            requestedSchema: { type: "object", properties: {} },
            _meta: {
                codex_approval_kind: "mcp_tool_call",
                tool_name: "tasks_comment",
                tool_params: { task: "POL-1" },
                persist: ["session", "always"]
            }
        };
        const ask = readMcpAsk(params)!;
        expect(mcpAskPrompt(ask)).toMatchObject({
            tool: "mcp__polaris__tasks_comment",
            detail: '{"task":"POL-1"}',
            input: { task: "POL-1" }
        });
        expect(mcpAskAnswer(ask, "allow")).toEqual({ action: "accept", content: {}, _meta: null });
        expect(mcpAskAnswer(ask, "always")).toEqual({
            action: "accept",
            content: {},
            _meta: { persist: "session" }
        });
        expect(mcpAskAnswer(ask, "deny")).toMatchObject({ action: "decline" });
        expect(mcpAskAnswer(ask, "expired")).toMatchObject({ action: "cancel" });
        // A form a server sends itself is not an approval of a tool.
        expect(readMcpAsk({ ...params, _meta: null })).toBeNull();
    });

    it("offers Chat for Codex on a container or a server, not on a computer", () => {
        expect(usesAppServer("codex")).toBe(true);
        expect(usesAppServer("claude")).toBe(false);
        expect(chatAvailable("codex", "local")).toBe(true);
        expect(chatAvailable("codex", "host")).toBe(true);
        expect(chatAvailable("codex", "computer")).toBe(false);
        expect(usesAcp({ cli: "codex", place: "local", surface: "chat" })).toBe(true);
        expect(usesAcp({ cli: "codex", place: "local", surface: "terminal" })).toBe(false);
    });

    it("keeps full access as the terminal's own bypass", () => {
        expect(MODE_SETTINGS.full).toEqual({
            approvalPolicy: "never",
            sandbox: "danger-full-access",
            sandboxPolicy: { type: "dangerFullAccess" }
        });
        expect(CODEX_APP_SERVER_ARGV).toEqual(["codex", "app-server"]);
    });

    it("keeps each item once, its message from the completed item", () => {
        const normalizer = new CodexNormalizer("thr", () => 1);
        const command = { type: "commandExecution", id: "c", command: "ls", status: "inProgress" };
        expect(normalizer.started(command).map((row) => row.vendorId)).toEqual(["thr:c:call"]);
        const done = normalizer.completed({
            ...command,
            status: "failed",
            exitCode: 2,
            aggregatedOutput: "no"
        });
        expect(done).toEqual([
            {
                vendorId: "thr:c:result",
                role: "agent",
                kind: "result",
                subject: "error",
                ref: "c",
                body: "no",
                at: 1
            }
        ]);
        expect(normalizer.completed({ ...command, status: "failed" })).toEqual([]);
        expect(
            normalizer.started({ type: "reasoning", id: "r", summary: [], content: [] })
        ).toEqual([]);
        expect(normalizer.completed({ type: "contextCompaction", id: "k" })[0]).toMatchObject({
            subject: "compacted"
        });
        expect(
            normalizer.completed({ type: "agentMessage", id: "m", text: "  hi " })[0]
        ).toMatchObject({
            role: "agent",
            kind: "text",
            body: "hi"
        });
        expect(normalizer.finish("interrupted", "t")[0]).toMatchObject({
            kind: "marker",
            subject: "interrupted"
        });
        expect(normalizer.finish("completed", "t")).toEqual([]);
    });
});

describe("CodexSessionDriver against a fake app-server on stdio", () => {
    it("starts a thread, asks before a command, and records the turn as history", async () => {
        const { driver, pipe, rows, events, asked, vendorIds, started } = harness();
        await driver.prompt("run tests");
        await until(() => !driver.busy);
        await driver.settled();

        expect(started).toEqual([["codex", "app-server"]]);
        expect(vendorIds).toEqual(["thr_123"]);
        const sent = pipe.received();
        expect(methods(pipe).slice(0, 4)).toEqual([
            "initialize",
            "initialized",
            "thread/start",
            "turn/start"
        ]);
        expect(sent[0]!.params).toEqual({
            clientInfo: { name: "polaris", title: "Polaris", version: "1" }
        });
        expect(sent[2]!.params).toEqual({
            cwd: "/work",
            approvalPolicy: "never",
            sandbox: "danger-full-access"
        });
        expect(sent[3]!.params).toEqual({
            threadId: "thr_123",
            input: [{ type: "text", text: "run tests" }],
            approvalPolicy: "never",
            sandboxPolicy: { type: "dangerFullAccess" }
        });
        // The request Polaris does not model was answered, with an error.
        expect(sent).toContainEqual({
            answered: "item/tool/requestUserInput",
            reply: {
                id: "srv-1",
                error: { code: -32601, message: "Polaris does not answer this request." }
            }
        });
        expect(sent).toContainEqual({ id: "srv-2", result: { decision: "accept" } });
        expect(asked).toMatchObject([
            { tool: "shell", detail: "npm test\nRun the test suite", command: "npm test" }
        ]);

        expect(rows.map((row) => [row.role, row.kind, row.subject, row.body])).toEqual([
            ["user", "text", "", "run tests"],
            ["agent", "tool", "shell", "npm test"],
            ["agent", "result", "", "42 passed"],
            ["agent", "text", "", "All done."]
        ]);
        expect(events.map((event) => event.kind)).toEqual([
            "prompt",
            "permission",
            "tool.start",
            "turn.end"
        ]);
        driver.close();
    });

    it("draws the answer as its deltas arrive and ends the draft once the item is whole", async () => {
        const { driver, drafts } = harness();
        await driver.prompt("run tests");
        await until(() => !driver.busy);
        await driver.settled();
        const thought = drafts.slice(0, drafts.indexOf("end") + 1);
        expect(thought).toEqual([
            ["thought:1", "**Reading"],
            ["thought:1", "**Reading it**"],
            ["thought:1", "**Reading it**\n\n**Checking**"],
            "end"
        ]);
        drafts.splice(0, thought.length);
        const grown = drafts.filter((call) => call !== "end");
        expect(grown.map((call) => call[1])).toEqual(["All ", "All done."]);
        expect(new Set(grown.map((call) => call[0])).size).toBe(1);
        // Ended when the item completed, before the turn did.
        expect(drafts.indexOf("end")).toBe(grown.length);
        expect(drafts.at(-1)).toBe("end");
        driver.close();
    });

    it("declines a command the person denied", async () => {
        const { driver, pipe, rows, events } = harness({ answer: "deny" });
        await driver.prompt("run tests");
        await until(() => !driver.busy);
        await driver.settled();
        expect(pipe.received()).toContainEqual({ id: "srv-2", result: { decision: "decline" } });
        expect(rows.find((row) => row.kind === "result")).toMatchObject({ subject: "error" });
        expect(events.map((event) => event.kind)).toEqual(["prompt", "permission", "turn.end"]);
        driver.close();
    });

    it("runs every turn on the model and speed the session is set to by then", async () => {
        const picked = { model: "gpt-small" as string | null, fast: false };
        const { driver, pipe, ended } = harness({ picked });
        const said = async (text: string) => {
            const before = ended.length;
            await driver.prompt(text);
            await until(() => ended.length > before);
            const turns = pipe.received().filter((frame) => frame.method === "turn/start");
            return turns.at(-1)!.params as Record<string, unknown>;
        };
        const first = await said("one");
        expect(first.model).toBe("gpt-small");
        expect(first).not.toHaveProperty("serviceTier");
        picked.model = "gpt-main";
        picked.fast = true;
        expect(await said("two")).toMatchObject({ model: "gpt-main", serviceTier: "priority" });
        // Codex keeps both for the turns after, so the default is said too.
        picked.model = "gpt-small";
        picked.fast = false;
        expect(await said("three")).toMatchObject({ model: "gpt-small", serviceTier: "default" });
        picked.model = null;
        expect((await said("four")).model).toBe("gpt-main");
        expect(await said("five")).not.toHaveProperty("model");
        const opened = pipe.received().find((frame) => frame.method === "thread/start");
        expect(opened?.params).toMatchObject({ model: "gpt-small" });
    });

    it("reopens the stored thread instead of starting one", async () => {
        const { driver, pipe } = harness({ vendorSessionId: "thr_123" });
        await driver.prompt("hello");
        await until(() => !driver.busy);
        expect(methods(pipe).slice(0, 4)).toEqual([
            "initialize",
            "initialized",
            "thread/resume",
            "turn/start"
        ]);
        expect(pipe.received()[2]!.params).toEqual({ threadId: "thr_123", excludeTurns: true });
        driver.close();
    });

    it("starts a new thread when the stored one cannot be reopened", async () => {
        const { driver, pipe, vendorIds } = harness({ vendorSessionId: "thr_gone" });
        await driver.prompt("hello");
        await until(() => !driver.busy);
        expect(methods(pipe).slice(0, 5)).toEqual([
            "initialize",
            "initialized",
            "thread/resume",
            "thread/start",
            "turn/start"
        ]);
        expect(vendorIds).toEqual(["thr_123"]);
        driver.close();
    });

    it("puts the old conversation's summary in front of the first prompt after a refused resume, once", async () => {
        const asked: string[] = [];
        const { driver, pipe } = harness({
            vendorSessionId: "thr_gone",
            resumeRefused: async (id) => {
                asked.push(id);
                return "<polaris-handoff>earlier: fixed the login form</polaris-handoff>";
            }
        });
        await driver.prompt("and now the tests");
        await until(() => !driver.busy);
        await driver.prompt("thanks");
        await until(() => !driver.busy);
        const texts = pipe
            .received()
            .filter((frame) => frame.method === "turn/start")
            .map((frame) => (frame.params as { input: { text: string }[] }).input[0]!.text);
        expect(asked).toEqual(["session-1"]);
        expect(texts).toEqual([
            "<polaris-handoff>earlier: fixed the login form</polaris-handoff>\n\nand now the tests",
            "thanks"
        ]);
        driver.close();
    });

    it("carries no summary when the stored thread reopens", async () => {
        const asked: string[] = [];
        const { driver, pipe } = harness({
            vendorSessionId: "thr_123",
            resumeRefused: async (id) => {
                asked.push(id);
                return "summary";
            }
        });
        await driver.prompt("hello");
        await until(() => !driver.busy);
        const start = pipe.received().find((frame) => frame.method === "turn/start");
        expect((start!.params as { input: { text: string }[] }).input[0]!.text).toBe("hello");
        expect(asked).toEqual([]);
        driver.close();
    });

    it("interrupts the running turn and marks it as stopped", async () => {
        const { driver, pipe, rows, events } = harness();
        await driver.prompt("hold");
        await until(() => rows.some((row) => row.role === "user"));
        await driver.cancel();
        await until(() => !driver.busy);
        await driver.settled();
        const interrupt = pipe.received().find((frame) => frame.method === "turn/interrupt");
        expect(interrupt?.params).toEqual({ threadId: "thr_123", turnId: "turn_1" });
        expect(rows.at(-1)).toMatchObject({ kind: "marker", subject: "interrupted" });
        expect(events.at(-1)?.kind).toBe("turn.end");
        driver.close();
    });

    it("sends the next queued message once a completed turn is recorded, and holds it after a failed one", async () => {
        const done = harness();
        await done.driver.prompt("run tests");
        await until(() => done.ended.length > 0);
        expect(done.ended).toEqual(["session-1"]);
        expect(done.events.at(-1)?.kind).toBe("turn.end");
        done.driver.close();

        const failed = harness();
        await failed.driver.prompt("break");
        await until(() => !failed.driver.busy);
        await failed.driver.settled();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(failed.ended).toEqual([]);
        failed.driver.close();
    });

    it("reports a failed turn in Polaris's words", async () => {
        const { driver, events, failures } = harness();
        await driver.prompt("break");
        await until(() => !driver.busy);
        await driver.settled();
        expect(events.at(-1)).toEqual({
            kind: "turn.failed",
            detail: FAILURE_SENTENCES.usage,
            subject: ""
        });
        // Codex's own words reach the account rotation.
        await until(() => failures.length === 1);
        driver.close();
    });

    it("refuses a second message while a turn runs", async () => {
        const { driver } = harness();
        await driver.prompt("hold");
        await expect(driver.prompt("again")).rejects.toThrow(/still on the last message/);
        await driver.cancel().catch(() => undefined);
        driver.close();
    });

    it("puts a mode picked mid-session on the next turn", async () => {
        const { driver, pipe } = harness({ mode: "full" });
        await driver.setMode("ask");
        await driver.prompt("hello");
        await until(() => !driver.busy);
        const turn = pipe.received().find((frame) => frame.method === "turn/start");
        expect(turn?.params).toMatchObject({
            approvalPolicy: "on-request",
            sandboxPolicy: { type: "readOnly" }
        });
        const thread = pipe.received().find((frame) => frame.method === "thread/start");
        expect(thread?.params).toMatchObject({
            approvalPolicy: "on-request",
            sandbox: "read-only"
        });
        driver.close();
    });

    it("starts nothing on a Codex without app-server, so the session goes back to its terminal", async () => {
        const { driver, started } = harness({ help: OLD_HELP });
        await expect(driver.prompt("hello")).rejects.toBeInstanceOf(CodexAppServerMissing);
        expect(started).toEqual([]);
        const unreadable = harness({ help: null });
        await expect(unreadable.driver.prompt("hello")).rejects.toBeInstanceOf(
            CodexAppServerMissing
        );
    });
});

describe("CodexSessionDriver when Codex stops answering", () => {
    const sent = (pipe: StdioPipe, method: string) =>
        pipe.received().filter((frame) => frame.method === method);

    it("gives up on a silent initialize with a reason the person can read", async () => {
        const { driver } = harness({
            env: { FAKE_SILENT: "initialize" },
            timeouts: { initialize: 50 }
        });
        await expect(driver.prompt("hello")).rejects.toMatchObject({
            name: "AcpRefusal",
            message: FAILURE_SENTENCES.timeout
        });
        expect(driver.busy).toBe(false);
        driver.close();
    });

    it("fails the turn when turn/start is never answered", async () => {
        const { driver, events } = harness({
            env: { FAKE_SILENT: "turn/start" },
            timeouts: { turnStart: 100 }
        });
        await driver.prompt("hello");
        expect(driver.busy).toBe(false);
        expect(events.at(-1)).toEqual({
            kind: "turn.failed",
            detail: FAILURE_SENTENCES.timeout,
            subject: ""
        });
        driver.close();
    });

    it("stops a session that is still starting", async () => {
        const { driver, pipe, events } = harness({ env: { FAKE_SILENT: "initialize" } });
        const sending = driver.prompt("hello");
        await until(() => sent(pipe, "initialize").length > 0);
        expect(await driver.cancel()).toBe(true);
        await sending;
        expect(driver.busy).toBe(false);
        expect(events.map((event) => event.kind)).toEqual(["prompt", "turn.end"]);
        expect(sent(pipe, "turn/start")).toEqual([]);
        driver.close();
    });

    it("interrupts a turn stopped before Codex named it", async () => {
        const { driver, pipe, events } = harness({ env: { FAKE_TURN_DELAY_MS: "200" } });
        const sending = driver.prompt("hold");
        await until(() => sent(pipe, "turn/start").length > 0);
        expect(await driver.cancel()).toBe(true);
        await sending;
        await until(() => !driver.busy);
        expect(sent(pipe, "turn/interrupt")[0]?.params).toEqual({
            threadId: "thr_123",
            turnId: "turn_1"
        });
        expect(events.at(-1)?.kind).toBe("turn.end");
        driver.close();
    });

    it("ends a stopped turn whose id never arrives", async () => {
        const { driver, pipe, events } = harness({
            env: { FAKE_SILENT: "turn/start" },
            timeouts: { stop: 50 }
        });
        const sending = driver.prompt("hello");
        await until(() => sent(pipe, "turn/start").length > 0);
        expect(await driver.cancel()).toBe(true);
        await sending;
        expect(driver.busy).toBe(false);
        expect(events.at(-1)?.kind).toBe("turn.end");
        driver.close();
    });

    it("ends the turn when the interrupt is never answered", async () => {
        const { driver, events } = harness({
            env: { FAKE_SILENT: "turn/interrupt" },
            timeouts: { interrupt: 50 }
        });
        await driver.prompt("hold");
        expect(await driver.cancel()).toBe(true);
        await until(() => !driver.busy);
        expect(events.at(-1)?.kind).toBe("turn.end");
        driver.close();
    });

    it("starts one turn for two sends at once", async () => {
        const { driver, pipe } = harness();
        const results = await Promise.allSettled([driver.prompt("hold"), driver.prompt("again")]);
        expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
        expect(sent(pipe, "turn/start")).toHaveLength(1);
        await driver.cancel();
        driver.close();
    });
});

describe("CodexSessionDriver reopening a thread", () => {
    it("retries a passing failure and keeps the thread", async () => {
        const { driver, pipe } = harness({
            vendorSessionId: "thr_123",
            env: { FAKE_RESUME_FAILS: "1" }
        });
        await driver.prompt("hello");
        expect(methods(pipe).filter((method) => method === "thread/resume")).toHaveLength(2);
        expect(methods(pipe)).not.toContain("thread/start");
        driver.close();
    });

    it("fails visibly instead of starting a new thread when it keeps failing", async () => {
        const { driver, pipe, vendorIds } = harness({
            vendorSessionId: "thr_123",
            env: { FAKE_RESUME_FAILS: "9" }
        });
        await expect(driver.prompt("hello")).rejects.toMatchObject({ name: "AcpRefusal" });
        expect(methods(pipe)).not.toContain("thread/start");
        expect(vendorIds).toEqual([]);
        driver.close();
    });
});

describe("why Codex failed", () => {
    it("reads a reason without repeating what Codex said", () => {
        expect(codexFailureOf("unexpected status 401 Unauthorized")).toBe("auth");
        expect(codexFailureOf("The model `x` does not exist")).toBe("model");
        expect(codexFailureOf('failed "serverOverloaded"')).toBe("provider");
        expect(codexFailureOf("stream disconnected before completion")).toBe("connection");
        expect(codexFailureOf(new CodexRpcError(-32603, "/root/.codex: denied"))).toBe("unknown");
    });

    it("takes only Codex's own words for a missing thread", () => {
        expect(
            isMissingThread(new CodexRpcError(-32600, "no rollout found for thread id abc"))
        ).toBe(true);
        expect(isMissingThread(new CodexRpcError(-32603, "failed to read thread: busy"))).toBe(
            false
        );
        expect(isMissingThread(new Error("thread not found"))).toBe(false);
    });
});

vi.setConfig({ testTimeout: 20_000 });
