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

    it("resolves exactly as before with no setting and no override", async () => {
        const result = await resolvedStart(USER, { pick, title: "t" });
        expect(result).toEqual({
            input: { title: "t", cli: "claude", accountId: "a1", useMachineLogin: false, modelChoice: null }
        });
    });

    it("starts an API key on native, signed in with nothing, when native is picked", async () => {
        const result = await resolvedStart(USER, { pick, title: "t", engine: NATIVE_ENGINE });
        expect(result).toEqual({
            input: { title: "t", cli: NATIVE_ENGINE, accountId: null, useMachineLogin: false, modelChoice: null }
        });
    });

    it("never passes the override through to the start input", async () => {
        const result = await resolvedStart(USER, { pick, engine: "claude" });
        expect("input" in result && "engine" in result.input).toBe(false);
    });

    it("uses the person's setting where it serves the pick", async () => {
        preferences.sessionEngine = "opencode";
        const result = await resolvedStart(USER, { pick });
        expect("input" in result && result.input.cli).toBe("opencode");
        expect("input" in result && result.input.accountId).toBe("a1");
    });

    it("takes the session's override over the setting", async () => {
        preferences.sessionEngine = "opencode";
        const result = await resolvedStart(USER, { pick, engine: "claude" });
        expect("input" in result && result.input.cli).toBe("claude");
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
        preferences.sessionEngine = null;
        const fromOverride = await resolvedStart(USER, { pick, engine: NATIVE_ENGINE });
        expect("input" in fromOverride && fromOverride.input.cli).toBe(NATIVE_ENGINE);
        // The source's default model: the launch sends Polar's Automatic.
        expect("input" in fromOverride && fromOverride.input.modelChoice).toBeNull();
    });

    it("keeps a task on the person's computer on its CLI even when native was asked for", async () => {
        preferences.sessionEngine = NATIVE_ENGINE;
        const onComputer = await resolvedStart(USER, { pick, place: "computer", engine: NATIVE_ENGINE });
        expect("input" in onComputer && onComputer.input.cli).toBe("claude");
        const onServer = await resolvedStart(USER, { pick, place: "host" });
        expect("input" in onServer && onServer.input.cli).toBe(NATIVE_ENGINE);
    });

    it("runs native on a computer whose desktop app announces it, and the CLI on an older one", async () => {
        computers.nativeAgent = true;
        const current = await resolvedStart(USER, { pick, place: "computer", runnerId: "r1", engine: NATIVE_ENGINE });
        expect("input" in current && current.input.cli).toBe(NATIVE_ENGINE);
        computers.nativeAgent = false;
        const older = await resolvedStart(USER, { pick, place: "computer", runnerId: "r1", engine: NATIVE_ENGINE });
        expect("input" in older && older.input.cli).toBe("claude");
        // Somebody else's computer reads as one that does not run it.
        computers.nativeAgent = true;
        const foreign = await resolvedStart(USER, { pick, place: "computer", runnerId: "r2", engine: NATIVE_ENGINE });
        expect("input" in foreign && foreign.input.cli).toBe("claude");
    });

    it("never starts native for a subscription", async () => {
        options.rows = [{ ...anthropicKey("claude"), apiKey: false, env: "CLAUDE_CODE_OAUTH_TOKEN" }];
        const result = await resolvedStart(USER, { pick, engine: NATIVE_ENGINE });
        expect("input" in result && result.input.cli).toBe("claude");
    });

    it("ignores an engine that cannot serve the pick, or is not an engine id", async () => {
        const unserved = await resolvedStart(USER, { pick, engine: "codex" });
        const garbage = await resolvedStart(USER, { pick, engine: "../bin/sh" });
        // Both read as Automatic, which keeps today's engine.
        expect("input" in unserved && unserved.input.cli).toBe("claude");
        expect("input" in garbage && garbage.input.cli).toBe("claude");
    });

    it("starts on Automatic when the setting cannot be read", async () => {
        preferences.fail = true;
        const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const result = await resolvedStart(USER, { pick });
        expect("input" in result && result.input.cli).toBe("claude");
        spy.mockRestore();
    });

    it("still refuses a pick that is not the person's", async () => {
        const result = await resolvedStart(USER, { pick: { ...pick, source: "account:other" } });
        expect(result).toEqual({ error: "code.noSource" });
    });
});
