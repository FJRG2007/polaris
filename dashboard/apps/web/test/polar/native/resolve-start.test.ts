// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const options = vi.hoisted(() => ({ rows: [] as unknown[] }));
const preferences = vi.hoisted(() => ({ sessionEngine: null as string | null, fail: false }));

vi.mock("@/lib/agents/agent-readiness", () => ({ agentOptionsFor: async () => options.rows }));
vi.mock("@/lib/polar/preferences", () => ({
    polarPreferences: async () => {
        if (preferences.fail) throw new Error("column missing");
        return { sessionEngine: preferences.sessionEngine };
    }
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
const computers = vi.hoisted(() => ({ nativeAgent: false }));
vi.mock("@/lib/computers/computer-service", () => ({
    computerFor: async (userId: string, runnerId: string) =>
        userId === "u1" && runnerId === "r1" ? { id: "r1", name: "Desk", online: true, nativeAgent: computers.nativeAgent } : null
}));

import { resolvedStart } from "@/lib/polar/agents/resolve-start";
import { NATIVE_ENGINE } from "@/lib/polar/native/engine-choice";

const USER = { id: "u1" } as Parameters<typeof resolvedStart>[0];

/** One Anthropic API key linked to both Claude Code and OpenCode. */
const anthropicKey = (cli: string) => ({
    key: `${cli}:a1`,
    cli,
    readiness: "ready",
    accountId: "a1",
    account: "key",
    mine: true,
    machine: false,
    apiKey: true,
    env: "ANTHROPIC_API_KEY"
});

const pick = { source: "account:a1", provider: "anthropic", model: null };

describe("resolvedStart engine choice", () => {
    beforeEach(() => {
        computers.nativeAgent = false;
        options.rows = [anthropicKey("claude"), anthropicKey("opencode")];
        preferences.sessionEngine = null;
        preferences.fail = false;
    });

    it("starts an API key on native, signed in with nothing, with no setting and no override (BUG-0278)", async () => {
        const result = await resolvedStart(USER, { pick, title: "t" });
        expect(result).toEqual({
            input: { title: "t", cli: NATIVE_ENGINE, accountId: null, useMachineLogin: false, modelChoice: null }
        });
    });

    it("never passes the override through to the start input", async () => {
        const result = await resolvedStart(USER, { pick, engine: "claude" });
        expect("input" in result && "engine" in result.input).toBe(false);
    });

    it("never starts a CLI for an API key, whatever the setting or the override names", async () => {
        preferences.sessionEngine = "opencode";
        for (const engine of [undefined, "opencode", "claude", "codex", "../bin/sh"]) {
            const result = await resolvedStart(USER, { pick, engine });
            expect("input" in result && result.input.cli).toBe(NATIVE_ENGINE);
        }
    });

    it("starts a Polar key provider's model on native, never on OpenCode - the session that sat on Starting", async () => {
        options.rows = [anthropicKey("opencode")];
        const numes = { source: "polar:numes", provider: "numes", model: "dealignai/deepseek-v4.1-flash-1017-uncensored" };
        for (const engine of [undefined, "opencode"]) {
            const result = await resolvedStart(USER, { pick: numes, title: "t", engine });
            expect(result).toMatchObject({
                input: {
                    cli: NATIVE_ENGINE,
                    accountId: null,
                    useMachineLogin: false,
                    modelChoice: { provider: "numes", model: "dealignai/deepseek-v4.1-flash-1017-uncensored" }
                }
            });
        }
    });

    it("starts native for an explicit pick, signed in with nothing, on the picked model", async () => {
        preferences.sessionEngine = NATIVE_ENGINE;
        const fromSetting = await resolvedStart(USER, { pick: { ...pick, model: "claude-sonnet-5-5" }, title: "t" });
        expect(fromSetting).toEqual({
            input: {
                title: "t",
                cli: NATIVE_ENGINE,
                accountId: null,
                useMachineLogin: false,
                modelChoice: { provider: "anthropic", model: "claude-sonnet-5-5", payer: null }
            }
        });
    });

    it("keeps an API key on native on a computer too: an older app refuses it with the update, never a CLI", async () => {
        for (const nativeAgent of [true, false]) {
            computers.nativeAgent = nativeAgent;
            const result = await resolvedStart(USER, { pick, place: "computer", runnerId: "r1" });
            expect("input" in result && result.input.cli).toBe(NATIVE_ENGINE);
        }
        const onServer = await resolvedStart(USER, { pick, place: "host" });
        expect("input" in onServer && onServer.input.cli).toBe(NATIVE_ENGINE);
    });

    it("never starts native for a subscription, and keeps its CLI choice", async () => {
        options.rows = [
            { ...anthropicKey("claude"), apiKey: false, env: "CLAUDE_CODE_OAUTH_TOKEN" },
            { ...anthropicKey("opencode"), apiKey: false, env: "CLAUDE_CODE_OAUTH_TOKEN" }
        ];
        const automatic = await resolvedStart(USER, { pick, engine: NATIVE_ENGINE });
        expect("input" in automatic && automatic.input.cli).toBe("claude");
        preferences.sessionEngine = "opencode";
        const setting = await resolvedStart(USER, { pick });
        expect("input" in setting && setting.input.cli).toBe("opencode");
        const override = await resolvedStart(USER, { pick, engine: "claude" });
        expect("input" in override && override.input.cli).toBe("claude");
    });

    it("starts on Automatic when the setting cannot be read", async () => {
        preferences.fail = true;
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const result = await resolvedStart(USER, { pick });
        expect("input" in result && result.input.cli).toBe(NATIVE_ENGINE);
        spy.mockRestore();
    });

    it("still refuses a pick that is not the person's", async () => {
        const result = await resolvedStart(USER, { pick: { ...pick, source: "account:other" } });
        expect(result).toEqual({ error: "code.noSource" });
    });
});
