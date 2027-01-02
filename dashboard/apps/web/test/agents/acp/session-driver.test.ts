import { join } from "node:path";
import { readFileSync } from "node:fs";
import { FakePipe, noSleep } from "./fake-pipe";
import { describe, expect, it, vi } from "vitest";
import * as core from "@polaris/core";
import { acpLaunchCommand } from "@/lib/agents/acp/pipe-commands";
import type { HistoryRow } from "@/lib/agents/transcript-decoders";
import { AcpRefusal, AcpSessionDriver, meetsFloor, TOO_OLD, type DriverDeps } from "@/lib/agents/acp/session-driver";
import {
    acpBinding,
    acpModeFor,
    chatAvailable,
    CLAUDE_ACP_ADAPTER,
    readSurface,
    usesAcp
} from "@/lib/agents/acp/providers";

type Frame = Record<string, unknown>;

const AGENTS = [
    "claude",
    "gemini",
    "qwen",
    "kimi",
    "cursor",
    "droid",
    "grok",
    "opencode",
    "omp",
    "kimchi",
    "hermes",
    "command-code",
    "deepseek-harness",
    "copilot",
    "agy"
] as const;

function recorded(cli: string): Frame[] {
    return readFileSync(join(__dirname, "fixtures", "agents", `${cli}.jsonl`), "utf8")
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as Frame);
}

/** The agent's side of its recorded conversation, answering the ids the
 *  driver actually used. */
function agentFor(cli: string, options: { failPrompt?: boolean; holdPrompt?: boolean; refuseLoad?: boolean; steering?: boolean } = {}) {
    const frames = recorded(cli);
    const sessionId = (frames[1]!.result as { sessionId: string }).sessionId;
    let promptId: unknown = null;
    return (frame: Frame, pipe: FakePipe): void => {
        const answer = (result: unknown) => pipe.emit({ jsonrpc: "2.0", id: frame.id, result });
        switch (frame.method) {
            case "initialize":
                return answer(
                    options.steering
                        ? { ...(frames[0]!.result as Frame), _meta: { steering: { supported: true } } }
                        : frames[0]!.result
                );
            case "_session/steering":
                return answer({ outcome: "injected" });
            case "session/new":
                return answer(frames[1]!.result);
            case "session/load":
                if (options.refuseLoad)
                    return pipe.emit({ jsonrpc: "2.0", id: frame.id, error: { code: -32603, message: "Session not found" } });
                // A replay of the old conversation, then the answer.
                pipe.emit(frames[2]!);
                return answer({ modes: (frames[1]!.result as Frame).modes ?? null });
            case "session/set_mode":
                return answer({});
            case "session/cancel":
                if (promptId !== null)
                    pipe.emit({ jsonrpc: "2.0", id: promptId, result: { stopReason: "cancelled" } });
                return;
            case "session/prompt":
                promptId = frame.id;
                if (options.failPrompt)
                    return pipe.emit({ jsonrpc: "2.0", id: frame.id, error: { code: -32603, message: "boom /home/x" } });
                if (options.holdPrompt) return;
                for (const recordedFrame of frames.slice(2, 6)) pipe.emit(recordedFrame);
                return;
        }
        if (frame.id === 7 && "result" in frame) {
            pipe.emit(frames[6]!);
            pipe.emit(frames[7]!);
            pipe.emit({ ...frames[8]!, id: promptId });
        }
        void sessionId;
    };
}

function harness(
    cli: string,
    pipe: FakePipe,
    vendorSessionId: string | null = null,
    resumeRefused?: DriverDeps["resumeRefused"]
) {
    const rows: HistoryRow[] = [];
    const events: string[] = [];
    const vendorIds: string[] = [];
    const starts: (readonly string[])[] = [];
    const drafts: (readonly [string, string] | "end")[] = [];
    const binding = acpBinding(cli)!;
    const deps: DriverDeps = {
        session: async () => ({ binding, workdir: "/work/repo", vendorSessionId }),
        // Above every binding's floor.
        version: async () => "99.0.0",
        start: async (_id, argv) => {
            starts.push(argv);
        },
        resumeRefused,
        pipe: async () => pipe,
        storeRows: async (_id, stored) => {
            rows.push(...stored);
        },
        recordEvents: async (_id, recordedEvents) => {
            events.push(...recordedEvents.map((event) => event.kind));
        },
        recordVendorId: async (_id, id) => {
            vendorIds.push(id);
        },
        permission: () => async (request) => request.options.find((option) => option.kind === "allow_once")?.optionId ?? null,
        touch: () => undefined,
        drafts: () => ({ set: (id, text) => drafts.push([id, text]), end: () => drafts.push("end") }),
        log: () => undefined,
        pipeOptions: { sleep: noSleep, minPollMs: 0, maxPollMs: 0 },
        sleep: noSleep
    };
    return { driver: new AcpSessionDriver("session-1", deps), rows, events, vendorIds, starts, drafts };
}

describe("a first start that says nothing", () => {
    /** An agent whose first `silent` starts never answer. */
    function slowAgent(silent: number) {
        const answer = agentFor("opencode");
        let starts = 0;
        const pipe = new FakePipe((frame, self) => {
            if (frame.method === "initialize" && ++starts <= silent) return;
            answer(frame, self);
        });
        return harness("opencode", pipe);
    }

    it("starts the agent again and sends the message to that one", async () => {
        const { driver, starts, vendorIds } = slowAgent(1);
        (driver as unknown as { deps: { firstAnswerMs: number } }).deps.firstAnswerMs = 20;
        await driver.prompt("hola");
        await driver.settled();
        expect(starts).toHaveLength(2);
        expect(vendorIds).toHaveLength(1);
    });
});

describe("ACP provider bindings", () => {
    it("starts each agent with its documented ACP entry point", () => {
        expect(acpBinding("gemini")?.argv).toEqual(["gemini", "--acp"]);
        expect(acpBinding("qwen")?.argv).toEqual(["qwen", "--acp"]);
        expect(acpBinding("qwen")?.minVersion).toBe("0.16.0");
        expect(acpBinding("kimi")?.argv).toEqual(["kimi", "acp"]);
        expect(acpBinding("cursor")?.argv).toEqual(["cursor-agent", "acp"]);
        expect(acpBinding("droid")?.argv).toEqual(["droid", "exec", "--output-format", "acp"]);
        expect(acpBinding("grok")?.argv).toEqual(["grok", "agent", "stdio"]);
        expect(acpBinding("opencode")?.argv).toEqual(["opencode", "acp"]);
        expect(acpBinding("omp")?.argv).toEqual(["omp", "acp"]);
        expect(acpBinding("omp")?.minVersion).toBe("15.0.0");
        expect(acpBinding("kimchi")?.argv).toEqual(["kimchi", "--mode", "acp"]);
        expect(acpBinding("kimchi")?.minVersion).toBe("0.0.7");
        expect(acpBinding("hermes")?.argv).toEqual(["hermes", "acp"]);
        expect(acpBinding("command-code")?.argv).toEqual(["command-code", "acp"]);
        expect(acpBinding("deepseek-harness")?.argv).toEqual(["dsh", "--profile", "acp"]);
        expect(acpBinding("copilot")?.argv).toEqual(["copilot", "--acp"]);
        expect(acpBinding("agy")?.argv).toEqual(["agy", "acp"]);
        const claude = acpBinding("claude")!.argv;
        expect(claude.slice(0, 2)).toEqual(["sh", "-c"]);
        expect(claude[2]).toContain(`exec npx -y ${CLAUDE_ACP_ADAPTER}`);
        expect(claude[2]).toContain("CLAUDE_CODE_EXECUTABLE");
    });

    it("pins the Claude adapter to an exact version", () => {
        expect(CLAUDE_ACP_ADAPTER).toMatch(/^@agentclientprotocol\/claude-agent-acp@\d+\.\d+\.\d+$/);
    });

    it("gives every launch line one the pipe accepts", () => {
        for (const cli of AGENTS) expect(() => acpLaunchCommand("/state", acpBinding(cli)!.argv)).not.toThrow();
    });

    it("starts each one with a binary its catalog entry names", () => {
        for (const cli of AGENTS) {
            if (cli === "claude") continue;
            expect(core.agentCliById(cli)?.binaries).toContain(acpBinding(cli)!.argv[0]);
        }
    });

    it("has no binding for an agent not covered yet", () => {
        // Codex takes Chat over its own app-server, not ACP.
        expect(acpBinding("codex")).toBeNull();
        expect(chatAvailable("codex", "local")).toBe(true);
        // Pi has no ACP mode of its own, only third-party adapters.
        expect(acpBinding("pi")).toBeNull();
        expect(chatAvailable("pi", "local")).toBe(false);
    });

    it("keeps Chat off a computer's runner and off every session by default", () => {
        expect(chatAvailable("claude", "computer")).toBe(false);
        expect(chatAvailable("claude", "host")).toBe(true);
        expect(readSurface(null)).toBe("terminal");
        expect(readSurface("anything")).toBe("terminal");
        expect(usesAcp({ cli: "claude", place: "local", surface: "terminal" })).toBe(false);
        expect(usesAcp({ cli: "claude", place: "local", surface: "chat" })).toBe(true);
    });

    it("sends only a mode the agent offered", () => {
        const claude = acpBinding("claude")!;
        expect(acpModeFor(claude, "edits", [{ id: "default" }, { id: "acceptEdits" }])).toBe("acceptEdits");
        expect(acpModeFor(claude, "full", [{ id: "default" }])).toBeNull();
        expect(acpModeFor(acpBinding("gemini")!, "plan", [{ id: "plan" }])).toBeNull();
        expect(acpModeFor(acpBinding("cursor")!, "plan", [{ id: "agent" }, { id: "plan" }])).toBe("plan");
        const commandCode = acpBinding("command-code")!;
        const offered = (recorded("command-code")[1]!.result as { modes: { availableModes: { id: string }[] } }).modes
            .availableModes;
        expect(acpModeFor(commandCode, "ask", offered)).toBe("default");
        expect(acpModeFor(commandCode, "edits", offered)).toBe("auto-accept");
        expect(acpModeFor(commandCode, "plan", offered)).toBe("plan");
        expect(acpModeFor(commandCode, "full", offered)).toBe("bypass");
        const kimchi = acpBinding("kimchi")!;
        const kimchiModes = [{ id: "default" }, { id: "plan" }, { id: "auto" }, { id: "yolo" }];
        expect(acpModeFor(kimchi, "full", kimchiModes)).toBe("yolo");
        expect(acpModeFor(kimchi, "edits", kimchiModes)).toBeNull();
    });
});

describe.each(AGENTS)("recorded %s conversation through the driver", (cli) => {
    it("starts the agent, opens a session, stores the turn and reports it", async () => {
        const pipe = new FakePipe(agentFor(cli));
        const { driver, rows, events, vendorIds, starts } = harness(cli, pipe);
        await driver.prompt("Run the tests");
        await driver.settled();
        expect(starts).toEqual([acpBinding(cli)!.argv]);
        const sessionId = (recorded(cli)[1]!.result as { sessionId: string }).sessionId;
        expect(vendorIds).toEqual([sessionId]);
        expect(pipe.received.find((frame) => frame.method === "session/new")?.params).toMatchObject({ cwd: "/work/repo" });
        expect(rows.map((row) => [row.role, row.kind, row.body])).toEqual([
            ["agent", "text", "Looking at the tests."],
            ["agent", "tool", expect.stringContaining("npm test")],
            ["agent", "result", "12 passed"],
            ["agent", "text", "All green."]
        ]);
        // The call's own row reports its step first, as ACP sends the call
        // before asking; the approval then puts the session back to working,
        // in the order they arrived, as a hook does in a terminal.
        expect(events).toEqual(["prompt", "tool.start", "permission", "tool.start", "tool.end", "turn.end"]);
        expect(driver.busy).toBe(false);
        driver.close();
    });

    it("draws each message while it is gathered, under its row's id, and ends it", async () => {
        const pipe = new FakePipe(agentFor(cli));
        const { driver, rows, drafts } = harness(cli, pipe);
        await driver.prompt("Run the tests");
        await driver.settled();
        const texts = rows.filter((row) => row.kind === "text");
        const grown = drafts.filter((call) => call !== "end");
        expect(grown.length).toBeGreaterThan(0);
        // Every draft is the start of the row it becomes, under the same id.
        for (const [id, text] of grown) {
            const row = texts.find((candidate) => candidate.vendorId === id);
            expect(row?.body.startsWith(text.trim())).toBe(true);
        }
        expect(new Set(grown.map((call) => call[0]))).toEqual(new Set(texts.map((row) => row.vendorId)));
        expect(drafts.at(-1)).toBe("end");
        driver.close();
    });
});

describe("AcpSessionDriver", () => {
    it("reopens a stored conversation without storing its replay", async () => {
        const pipe = new FakePipe(agentFor("claude"));
        const { driver, rows, vendorIds } = harness("claude", pipe, "sess-claude-01");
        await driver.prompt("Again");
        await driver.settled();
        expect(pipe.received.some((frame) => frame.method === "session/new")).toBe(false);
        expect(pipe.received.find((frame) => frame.method === "session/load")?.params).toMatchObject({
            sessionId: "sess-claude-01"
        });
        expect(vendorIds).toEqual(["sess-claude-01"]);
        // The replayed "Looking at " chunk is not a row of its own.
        expect(rows.filter((row) => row.kind === "text").map((row) => row.body)).toEqual([
            "Looking at the tests.",
            "All green."
        ]);
        driver.close();
    });

    it("starts a new conversation that carries the old one's summary when session/load is refused", async () => {
        const asked: string[] = [];
        const pipe = new FakePipe(agentFor("claude", { refuseLoad: true }));
        const { driver } = harness("claude", pipe, "sess-gone", async (id) => {
            asked.push(id);
            return "<polaris-handoff>earlier work</polaris-handoff>";
        });
        await driver.prompt("Again");
        await driver.settled();
        const methods = pipe.received.map((frame) => frame.method);
        expect(methods).toContain("session/load");
        expect(methods).toContain("session/new");
        expect(asked).toEqual(["session-1"]);
        const prompt = pipe.received.find((frame) => frame.method === "session/prompt");
        expect(JSON.stringify(prompt?.params)).toContain(
            JSON.stringify("<polaris-handoff>earlier work</polaris-handoff>\n\nAgain").slice(1, -1)
        );
        driver.close();
    });

    it("asks for no summary when session/load reopens the conversation", async () => {
        const asked: string[] = [];
        const pipe = new FakePipe(agentFor("claude"));
        const { driver } = harness("claude", pipe, "sess-claude-01", async (id) => {
            asked.push(id);
            return "summary";
        });
        await driver.prompt("Again");
        await driver.settled();
        expect(asked).toEqual([]);
        driver.close();
    });

    it("changes mode to the offered id", async () => {
        const pipe = new FakePipe(agentFor("claude"));
        const { driver } = harness("claude", pipe);
        await driver.setMode("plan");
        expect(pipe.received.find((frame) => frame.method === "session/set_mode")?.params).toMatchObject({
            sessionId: "sess-claude-01",
            modeId: "plan"
        });
        await expect(driver.setMode("full")).resolves.toBeUndefined();
        driver.close();
    });

    it("steers a message into the running turn where the agent takes one", async () => {
        const pipe = new FakePipe(agentFor("claude", { holdPrompt: true, steering: true }));
        const { driver } = harness("claude", pipe);
        await driver.prompt("Fix the build");
        await expect(driver.steer("use the other file")).resolves.toBe(true);
        expect(pipe.received.find((frame) => frame.method === "_session/steering")?.params).toMatchObject({
            sessionId: "sess-claude-01",
            prompt: [{ type: "text", text: "use the other file" }],
            _meta: { steering: { idleBehavior: "promptRequired" } }
        });
        driver.close();
    });

    it("does not steer an agent that never said it can, nor an idle one", async () => {
        // Gemini's recorded start advertises no steering.
        const pipe = new FakePipe(agentFor("gemini", { holdPrompt: true }));
        const { driver } = harness("gemini", pipe);
        await expect(driver.steer("x")).resolves.toBe(false);
        await driver.prompt("Fix the build");
        await expect(driver.steer("x")).resolves.toBe(false);
        expect(pipe.received.some((frame) => frame.method === "_session/steering")).toBe(false);
        driver.close();
    });

    it("sends session/cancel even when this driver did not start the turn", async () => {
        // A dashboard restarted mid-turn holds no turn: the stop must still reach the agent.
        const pipe = new FakePipe(agentFor("cursor"));
        const { driver } = harness("cursor", pipe);
        await expect(driver.cancel()).resolves.toBe(true);
        await vi.waitFor(() => expect(pipe.received.some((frame) => frame.method === "session/cancel")).toBe(true));
        driver.close();
    });

    it("refuses a mode the agent does not have", async () => {
        const pipe = new FakePipe(agentFor("gemini"));
        const { driver } = harness("gemini", pipe);
        await expect(driver.setMode("plan")).rejects.toBeInstanceOf(AcpRefusal);
        driver.close();
    });

    it("refuses a second message mid-turn, and a cancel ends the turn as interrupted", async () => {
        const pipe = new FakePipe(agentFor("cursor", { holdPrompt: true }));
        const { driver, rows, events } = harness("cursor", pipe);
        await driver.prompt("Long job");
        await expect(driver.prompt("Another")).rejects.toBeInstanceOf(AcpRefusal);
        await vi.waitFor(() => expect(pipe.received.some((frame) => frame.method === "session/prompt")).toBe(true));
        await driver.cancel();
        await vi.waitFor(() => expect(driver.busy).toBe(false));
        await driver.settled();
        expect(rows.at(-1)).toMatchObject({ role: "system", kind: "marker", subject: "interrupted" });
        expect(events).toEqual(["prompt", "turn.end"]);
        driver.close();
    });

    it("reports a rejected turn as failed, in its own words rather than the agent's", async () => {
        const pipe = new FakePipe(agentFor("qwen", { failPrompt: true }));
        const recordedEvents: { kind: string; detail: string }[] = [];
        const { driver } = harness("qwen", pipe);
        (driver as unknown as { deps: DriverDeps }).deps.recordEvents = async (_id, list) => {
            recordedEvents.push(...list);
        };
        await driver.prompt("x");
        await driver.settled();
        expect(recordedEvents.at(-1)).toEqual({
            kind: "turn.failed",
            detail: "The agent stopped before it answered.",
            subject: ""
        });
        driver.close();
    });

    it("restarts the agent after the connection ended", async () => {
        const pipe = new FakePipe(agentFor("kimi"));
        const { driver, starts } = harness("kimi", pipe);
        await driver.prompt("one");
        await driver.settled();
        // The agent exits: the pipe reports it, and the connection ends.
        pipe.exitCode = 0;
        await vi.waitFor(async () => {
            await expect(driver.prompt("two").then(() => "sent", () => "refused")).resolves.toBe("refused");
        });
        pipe.exitCode = null;
        pipe.generation = "1700000000000000001-43";
        await driver.prompt("three");
        await driver.settled();
        expect(starts.length).toBeGreaterThanOrEqual(2);
        driver.close();
    });

    it("gives up on an agent that never appears on its pipe", async () => {
        const pipe = new FakePipe(agentFor("gemini"));
        pipe.running = false;
        const { driver } = harness("gemini", pipe);
        (driver as unknown as { deps: DriverDeps }).deps.startWaitMs = 0;
        await expect(driver.prompt("x")).rejects.toThrow("The agent did not start in time.");
    });
});

describe("an agent's version floor", () => {
    it("compares the first version on the line, and lets an unreadable one through", () => {
        expect(meetsFloor("0.16.0", "0.16.0")).toBe(true);
        expect(meetsFloor("qwen 0.17.1 (build x)", "0.16.0")).toBe(true);
        expect(meetsFloor("1.0.0", "0.16.0")).toBe(true);
        expect(meetsFloor("0.15.9", "0.16.0")).toBe(false);
        expect(meetsFloor("0.9.40", "0.16.0")).toBe(false);
        expect(meetsFloor("", "0.16.0")).toBe(true);
        expect(meetsFloor(null, "0.16.0")).toBe(true);
    });

    it("refuses Chat on a Qwen older than 0.16 before starting anything", async () => {
        const pipe = new FakePipe(agentFor("qwen"));
        const { driver, starts } = harness("qwen", pipe);
        const versions: string[] = [];
        (driver as unknown as { deps: DriverDeps }).deps.version = async (_id, binary) => {
            versions.push(binary);
            return "0.15.3";
        };
        await expect(driver.prompt("x")).rejects.toThrow(AcpRefusal);
        await expect(driver.prompt("x")).rejects.toThrow(TOO_OLD);
        expect(versions[0]).toBe("qwen");
        expect(starts).toHaveLength(0);
    });

    it("never asks an agent with no floor for its version", async () => {
        const pipe = new FakePipe(agentFor("gemini"));
        const { driver } = harness("gemini", pipe);
        let asked = false;
        (driver as unknown as { deps: DriverDeps }).deps.version = async () => {
            asked = true;
            return null;
        };
        await driver.prompt("hi");
        await driver.settled();
        expect(asked).toBe(false);
        driver.close();
    });
});

describe("frames captured from the real agents", () => {
    it("carries on past the Claude adapter's own sign-in notice after initialize", async () => {
        // Sent by @agentclientprotocol/claude-agent-acp 0.99.1 right after its
        // initialize answer, captured with no account signed in.
        const notice = {
            jsonrpc: "2.0",
            method: "_auth/status_update",
            params: { authStatus: { kind: "none", label: "Not logged in" } }
        };
        const inner = agentFor("claude");
        const pipe = new FakePipe((frame, fake) => {
            inner(frame, fake);
            if (frame.method === "initialize") fake.emit(notice);
        });
        const { driver, events } = harness("claude", pipe);
        await driver.prompt("hi");
        await driver.settled();
        expect(events).toContain("turn.end");
        driver.close();
    });

    it("reads each captured initialize answer as an agent that can reopen a conversation", () => {
        for (const cli of ["claude", "gemini", "qwen", "command-code", "droid", "opencode", "copilot"]) {
            const init = recorded(cli)[0]!.result as { agentCapabilities?: { loadSession?: boolean }; agentInfo?: { version?: string } };
            expect(init.agentCapabilities?.loadSession).toBe(true);
            expect(init.agentInfo?.version).not.toContain("fixture");
        }
    });
});
