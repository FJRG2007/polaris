/**
 * What a Chat session is set to - its model, effort, speed and mode - reaching
 * the agent, before the first message and after a change between two.
 *
 * Regression: the pick was written for the terminal only, so a Chat kept the
 * model it started on whatever the page said.
 */

import { describe, expect, it } from "vitest";
import { FakePipe, noSleep } from "./fake-pipe";
import { acpBinding, modeOfAcp } from "@/lib/agents/acp/providers";
import { AcpSessionDriver, type DriverDeps } from "@/lib/agents/acp/session-driver";
import { findOption, NO_SETTINGS, optionValue, type ChatSettings } from "@/lib/agents/acp/options";

type Frame = Record<string, unknown>;

const select = (id: string, category: string | null, values: string[]) => ({
    id,
    name: id,
    category,
    type: "select" as const,
    currentValue: values[0]!,
    options: values.map((value) => ({ value, name: value }))
});

const CLAUDE_OPTIONS = [
    select("model", "model", ["default", "claude-opus-5-6", "claude-sonnet-5-6"]),
    select("effort", "thought_level", ["default", "low", "high"]),
    select("fast", "model_config", ["off", "on"])
];
const MODES = ["default", "acceptEdits", "plan", "bypassPermissions"];

/** An agent with `options`, which refuses a value it does not list. */
function agent(options: ReturnType<typeof select>[]) {
    return (frame: Frame, pipe: FakePipe): void => {
        const params = (frame.params ?? {}) as Record<string, unknown>;
        const answer = (result: unknown) => pipe.emit({ jsonrpc: "2.0", id: frame.id, result });
        const opened = {
            modes: {
                currentModeId: "default",
                availableModes: MODES.map((id) => ({ id, name: id }))
            },
            configOptions: options
        };
        switch (frame.method) {
            case "initialize":
                return answer({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
            case "session/new":
                return answer({ sessionId: "sess-1", ...opened });
            case "session/load":
                return answer(opened);
            case "session/set_mode":
                return answer({});
            case "session/set_config_option": {
                const option = options.find((each) => each.id === params.configId);
                if (!option?.options.some((each) => each.value === params.value))
                    return pipe.emit({
                        jsonrpc: "2.0",
                        id: frame.id,
                        error: { code: -32602, message: "Invalid value" }
                    });
                return answer({ configOptions: options });
            }
            case "session/prompt":
                return answer({ stopReason: "end_turn" });
        }
    };
}

function chat(cli: string, options: ReturnType<typeof select>[], settings: Partial<ChatSettings>) {
    const now = { ...NO_SETTINGS, ...settings };
    const starts: (readonly string[])[] = [];
    const notices: string[] = [];
    const modes: string[] = [];
    // A pipe per start, as the launch truncates the last one.
    const pipes: FakePipe[] = [];
    let conversation: string | null = null;
    const deps: DriverDeps = {
        session: async () => ({
            binding: acpBinding(cli)!,
            workdir: "/work",
            vendorSessionId: conversation,
            settings: { ...now }
        }),
        version: async () => "99.0.0",
        start: async (_id, argv) => {
            starts.push(argv);
            pipes.push(new FakePipe(agent(options)));
        },
        pipe: async () => pipes.at(-1)!,
        storeRows: async () => undefined,
        recordEvents: async () => undefined,
        recordVendorId: async (_id, id) => {
            conversation = id;
        },
        recordMode: async (_id, mode) => {
            modes.push(mode);
        },
        notice: async (_id, text) => {
            notices.push(text);
        },
        permission: () => async () => null,
        touch: () => undefined,
        log: () => undefined,
        pipeOptions: { sleep: noSleep, minPollMs: 0, maxPollMs: 0 },
        sleep: noSleep
    };
    const driver = new AcpSessionDriver("session-1", deps);
    const say = async (text: string) => {
        await driver.prompt(text);
        await driver.settled();
    };
    const sent = () =>
        pipes
            .flatMap((pipe) => pipe.received)
            .flatMap((frame) => {
                const params = frame.params as Record<string, unknown>;
                if (frame.method === "session/set_config_option")
                    return [`${params.configId}=${params.value}`];
                if (frame.method === "session/set_mode") return [`mode=${params.modeId}`];
                return frame.method === "session/prompt" ? ["prompt"] : [];
            });
    return { driver, now, say, sent, starts, notices, modes, pipes };
}

describe("a Chat's model, effort, speed and mode", () => {
    it("are in force before the first message", async () => {
        const { driver, say, sent } = chat("claude", CLAUDE_OPTIONS, {
            model: "claude-opus-5-6",
            effort: "high",
            fast: true,
            mode: "full"
        });
        await say("hi");
        expect(sent()).toEqual([
            "model=claude-opus-5-6",
            "effort=high",
            "fast=on",
            "mode=bypassPermissions",
            "prompt"
        ]);
        driver.close();
    });

    it("change between two messages on the same conversation, and only what changed", async () => {
        const { driver, now, say, sent, starts } = chat("claude", CLAUDE_OPTIONS, {
            model: "claude-opus-5-6"
        });
        await say("one");
        await say("two");
        now.model = "claude-sonnet-5-6";
        await say("three");
        now.effort = "low";
        await say("four");
        now.model = null;
        await say("five");
        expect(sent()).toEqual([
            "model=claude-opus-5-6",
            "prompt",
            "prompt",
            "model=claude-sonnet-5-6",
            "prompt",
            "effort=low",
            "prompt",
            "model=default",
            "effort=low",
            "prompt"
        ]);
        expect(starts).toHaveLength(1);
        driver.close();
    });

    it("start the agent again, on the same conversation, for a model it will not change to", async () => {
        const { driver, now, say, starts, pipes } = chat("claude", CLAUDE_OPTIONS, {});
        await say("one");
        // Another provider's model: only the launch's environment names it.
        now.model = "deepseek-v4";
        await say("two");
        await say("three");
        expect(starts).toHaveLength(2);
        const methods = pipes[1]!.received.map((frame) => frame.method);
        expect(methods).toContain("session/load");
        expect(methods.filter((method) => method === "session/prompt")).toHaveLength(2);
        driver.close();
    });

    it("go on the launch line of an agent that offers no model to pick", async () => {
        const { driver, now, say, starts } = chat("gemini", [], { model: "gemini-4-pro" });
        await say("one");
        now.model = "gemini-4-flash";
        await say("two");
        expect(starts).toEqual([
            ["gemini", "--acp", "--model", "gemini-4-pro"],
            ["gemini", "--acp", "--model", "gemini-4-flash"]
        ]);
        driver.close();
    });

    it("say so once where the agent takes no model at all", async () => {
        const { driver, say, notices, starts } = chat("droid", [], { model: "glm-6" });
        await say("one");
        await say("two");
        expect(starts).toHaveLength(1);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain("glm-6");
        driver.close();
    });

    it("keep the mode the agent moved to when a plan was approved", async () => {
        const { driver, now, say, sent, modes, pipes } = chat("claude", CLAUDE_OPTIONS, {
            mode: "plan"
        });
        await say("plan it");
        pipes[0]!.emit({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
                sessionId: "sess-1",
                update: { sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" }
            }
        });
        while (modes.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
        expect(modes).toEqual(["edits"]);
        now.mode = "edits";
        await say("go on");
        expect(sent()).toEqual(["mode=plan", "prompt", "prompt"]);
        driver.close();
    });
});

describe("reading an agent's options", () => {
    it("finds them by the protocol's category before their id", () => {
        const options = [select("model", null, ["a"]), select("llm", "model", ["b"])];
        expect(findOption(options, "model")?.id).toBe("llm");
        expect(findOption(options, "effort")).toBeUndefined();
    });

    it("matches a model filed under its provider, unless two hold it", () => {
        const one = select("model", "model", ["openai/gpt-5.6", "zai/glm-6"]);
        expect(optionValue(one, "gpt-5.6")).toBe("openai/gpt-5.6");
        expect(optionValue(one, "anything")).toBeNull();
        const two = select("model", "model", ["openai/gpt-5.6", "azure/gpt-5.6"]);
        expect(optionValue(two, "gpt-5.6")).toBeNull();
        expect(optionValue(two, "azure/gpt-5.6")).toBe("azure/gpt-5.6");
    });

    it("knows a mode of the agent's as Polaris's", () => {
        const claude = acpBinding("claude")!;
        expect(modeOfAcp(claude, "bypassPermissions")).toBe("full");
        expect(modeOfAcp(claude, "default")).toBe("ask");
        expect(modeOfAcp(claude, "dontAsk")).toBeNull();
    });
});
