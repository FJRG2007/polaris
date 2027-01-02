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

const listed = vi.hoisted(() => ({ providers: [] as unknown[] }));
vi.mock("@/lib/polar/models", () => ({ polarModelOptions: async () => listed.providers }));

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

/** A provider's model as Polar lists it. */
const model = (provider: string, id: string, releaseDate: string) => ({
    provider,
    model: id,
    name: id,
    reasoning: true,
    attachment: true,
    contextTokens: 200_000,
    releaseDate
});
const provider = (slug: string, ...models: unknown[]) => ({ provider: slug, name: slug, models });
const OWN_MODEL = { provider: "anthropic", model: "claude-opus-5-6", payer: null };

const pick = { source: "account:a1", provider: "anthropic", model: null };

describe("resolvedStart engine choice", () => {
    beforeEach(() => {
        computers.nativeAgent = false;
        options.rows = [anthropicKey("claude"), anthropicKey("opencode")];
        preferences.sessionEngine = null;
        preferences.fail = false;
        listed.providers = [
            provider("groq", model("groq", "newer-and-faster", "2026-12-30")),
            provider(
                "anthropic",
                model("anthropic", "claude-sonnet-4-5", "2025-09-29"),
                model("anthropic", "claude-opus-5-6", "2026-11-01")
            )
        ];
    });

    it("starts an API key on native, signed in with nothing, with no setting and no override (BUG-0279)", async () => {
        const result = await resolvedStart(USER, { pick, title: "t" });
        expect(result).toEqual({
            input: { title: "t", cli: NATIVE_ENGINE, accountId: null, useMachineLogin: false, modelChoice: OWN_MODEL }
        });
    });

    it("keeps a key's default model on that key's provider, and says so when it lists none", async () => {
        listed.providers = [provider("groq", model("groq", "newer-and-faster", "2026-12-30"))];
        expect(await resolvedStart(USER, { pick })).toEqual({ error: "code.noDefaultModel" });
        const groq = await resolvedStart(USER, { pick: { source: "polar:groq", provider: "groq", model: null } });
        expect(groq).toMatchObject({ input: { modelChoice: { provider: "groq", model: "newer-and-faster" } } });
    });

    it("leaves Polar's Automatic choosing over every provider", async () => {
        const result = await resolvedStart(USER, { pick: { source: "polar:auto", provider: "auto", model: null } });
        expect(result).toMatchObject({ input: { cli: NATIVE_ENGINE, modelChoice: null } });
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
