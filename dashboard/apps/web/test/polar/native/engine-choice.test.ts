// @vitest-environment node
import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import {
    AUTO_ENGINE,
    NATIVE_ENGINE,
    NATIVE_RUNTIME_READY,
    NATIVE_SESSIONS_ENABLED,
    automaticEngine,
    engineFor,
    engineOptions,
    nativeCanServe,
    nativeRunsOn,
    sessionEngineSchema
} from "@/lib/polar/native/engine-choice";

const KNOWN = ["claude", "opencode", "codex", "gemini"];

const apiKey = { key: "account:a1", kind: "apiKey", engines: ["claude", "opencode"] } as const;
const polar = { key: "polar:openai", kind: "polar", engines: ["polar", "opencode"] } as const;
const plan = { key: "account:p1", kind: "subscription", engines: ["claude"] } as const;
const machine = { key: "machine:claude", kind: "machine", engines: ["claude"] } as const;
const server = { key: "server:claude", kind: "server", engines: ["claude"] } as const;

const optionOf = (options: ReturnType<typeof engineOptions>, id: string) => options.find((option) => option.id === id);

describe("engine choice switches", () => {
    it("ships with key-paid models on native (BUG-0279)", () => {
        expect(NATIVE_RUNTIME_READY).toBe(true);
        expect(NATIVE_SESSIONS_ENABLED).toBe(true);
    });

    it("names the engine as the session catalog does", () => {
        expect(NATIVE_ENGINE).toBe(core.NATIVE_AGENT_CLI);
        expect(core.agentCliById(NATIVE_ENGINE)?.binaries).toEqual(["polaris-agent"]);
    });
});

describe("nativeCanServe", () => {
    it("serves API keys and Polar providers only", () => {
        expect(nativeCanServe(apiKey)).toBe(true);
        expect(nativeCanServe(polar)).toBe(true);
        expect(nativeCanServe(plan)).toBe(false);
        expect(nativeCanServe(machine)).toBe(false);
        expect(nativeCanServe(server)).toBe(false);
    });
});

describe("engineOptions", () => {
    it("lists native first, enabled now that the runtime is ready", () => {
        expect(engineOptions(apiKey, KNOWN, null, false)[0]).toEqual({ id: NATIVE_ENGINE, disabled: "notReady" });
        expect(engineOptions(apiKey, KNOWN, null)[0]).toEqual({ id: NATIVE_ENGINE, disabled: null });
    });

    it("disables native on a person's computer, with that reason, and nowhere else", () => {
        expect(engineOptions(apiKey, KNOWN, null, true, "computer")[0]).toEqual({ id: NATIVE_ENGINE, disabled: "notOnComputer" });
        expect(engineOptions(apiKey, KNOWN, null, true, "local")[0]?.disabled).toBeNull();
        expect(engineOptions(apiKey, KNOWN, null, true, "host")[0]?.disabled).toBeNull();
        expect(nativeRunsOn("computer")).toBe(false);
        expect(nativeRunsOn(null)).toBe(true);
    });

    it("never lists native twice when the catalog names it too", () => {
        const ids = engineOptions(apiKey, [...KNOWN, NATIVE_ENGINE], null).map((option) => option.id);
        expect(ids.filter((id) => id === NATIVE_ENGINE)).toHaveLength(1);
    });

    it("says native cannot serve a subscription, even when ready", () => {
        expect(engineOptions(plan, KNOWN, null, true)[0]).toEqual({ id: NATIVE_ENGINE, disabled: "cannotServe" });
    });

    it("keeps the source's own engines first, then the rest of the catalog, without Polar's chat runtime", () => {
        const ids = engineOptions(polar, KNOWN, null).map((option) => option.id);
        expect(ids).toEqual([NATIVE_ENGINE, "opencode", "claude", "codex", "gemini"]);
        expect(ids).not.toContain("polar");
    });

    it("disables CLIs that cannot take the pick, and ones missing from the placement", () => {
        const both = { key: "account:p2", kind: "subscription", engines: ["claude", "opencode"] } as const;
        const options = engineOptions(both, KNOWN, new Set(["claude"]));
        expect(optionOf(options, "claude")?.disabled).toBeNull();
        expect(optionOf(options, "opencode")?.disabled).toBe("notInstalled");
        expect(optionOf(options, "codex")?.disabled).toBe("cannotServe");
    });

    it("disables nothing for being absent when the placement's tools are unknown", () => {
        const options = engineOptions(plan, KNOWN, null);
        expect(optionOf(options, "claude")?.disabled).toBeNull();
    });

    it("offers no CLI for a key-paid model: it is native's alone (BUG-0279)", () => {
        for (const source of [apiKey, polar]) {
            const options = engineOptions(source, KNOWN, null);
            expect(optionOf(options, NATIVE_ENGINE)?.disabled).toBeNull();
            for (const cli of KNOWN) expect(optionOf(options, cli)?.disabled).toBe("nativeOnly");
        }
    });

    it("lists each engine once", () => {
        const ids = engineOptions(apiKey, [...KNOWN, "claude"], null).map((option) => option.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe("automaticEngine", () => {
    it("is the CLI's engine while the switch is off", () => {
        for (const source of [apiKey, polar, plan, machine, server]) {
            expect(automaticEngine(source, "opencode", false, true)).toBe("opencode");
        }
    });

    it("as shipped, sends key-paid models to native and keeps the rest on their CLI", () => {
        for (const source of [apiKey, polar]) expect(automaticEngine(source, "opencode")).toBe(NATIVE_ENGINE);
        for (const source of [plan, machine, server]) expect(automaticEngine(source, "opencode")).toBe("opencode");
    });

    it("switched on, sends API keys and Polar providers to native and keeps the rest", () => {
        expect(automaticEngine(apiKey, "claude", true, true)).toBe(NATIVE_ENGINE);
        expect(automaticEngine(polar, "opencode", true, true)).toBe(NATIVE_ENGINE);
        for (const source of [plan, machine, server]) expect(automaticEngine(source, "claude", true, true)).toBe("claude");
    });

    it("stays on today's engine when switched on but the runtime is not ready", () => {
        expect(automaticEngine(apiKey, "opencode", true, false)).toBe("opencode");
    });

    it("sends API keys and Polar providers to native once both are on, never subscriptions", () => {
        expect(automaticEngine(apiKey, "claude", true, true)).toBe(NATIVE_ENGINE);
        expect(automaticEngine(polar, "opencode", true, true)).toBe(NATIVE_ENGINE);
        expect(automaticEngine(plan, "claude", true, true)).toBe("claude");
        expect(automaticEngine(machine, "claude", true, true)).toBe("claude");
        expect(automaticEngine(server, "claude", true, true)).toBe("claude");
    });
});

describe("engineFor", () => {
    const base = { source: apiKey, fallback: "claude", known: KNOWN, installed: null } as const;

    it("is exactly the fallback with no setting and no override while the switch is off", () => {
        expect(engineFor({ ...base, setting: null, override: null, enabled: false })).toBe("claude");
        expect(engineFor({ ...base, setting: AUTO_ENGINE, override: AUTO_ENGINE, enabled: false })).toBe("claude");
    });

    it("is native for an API key as shipped and once switched on", () => {
        expect(engineFor({ ...base, setting: null, override: null })).toBe(NATIVE_ENGINE);
        expect(engineFor({ ...base, setting: null, override: null, enabled: true })).toBe(NATIVE_ENGINE);
        expect(engineFor({ ...base, setting: AUTO_ENGINE, override: AUTO_ENGINE, enabled: true })).toBe(NATIVE_ENGINE);
    });

    it("ignores an explicit native pick while the runtime is not ready", () => {
        expect(engineFor({ ...base, setting: NATIVE_ENGINE, override: null, nativeReady: false })).toBe("claude");
        expect(engineFor({ ...base, setting: null, override: NATIVE_ENGINE, nativeReady: false })).toBe("claude");
    });

    it("honors an explicit native pick now that the runtime is ready", () => {
        expect(engineFor({ ...base, setting: NATIVE_ENGINE, override: null })).toBe(NATIVE_ENGINE);
        expect(engineFor({ ...base, setting: null, override: NATIVE_ENGINE })).toBe(NATIVE_ENGINE);
    });

    it("never hands a key-paid model to a CLI, even on a computer whose app predates native (refused there with the update)", () => {
        expect(engineFor({ ...base, setting: NATIVE_ENGINE, override: null, place: "computer" })).toBe(NATIVE_ENGINE);
        expect(engineFor({ ...base, setting: null, override: null, place: "computer" })).toBe(NATIVE_ENGINE);
        expect(engineFor({ ...base, setting: "opencode", override: "opencode", place: "local" })).toBe(NATIVE_ENGINE);
        // Switched off, the old placement rule still holds.
        expect(engineFor({ ...base, setting: NATIVE_ENGINE, override: null, place: "computer", enabled: false })).toBe("claude");
    });

    it("runs native on a computer whose app announces it", () => {
        expect(engineFor({ ...base, setting: NATIVE_ENGINE, override: null, place: "computer", computerNative: true })).toBe(NATIVE_ENGINE);
        expect(engineFor({ ...base, setting: null, override: null, enabled: true, place: "computer", computerNative: true })).toBe(NATIVE_ENGINE);
    });

    it("takes the override over the setting, and the setting over Automatic, for a subscription", () => {
        const both = { key: "account:p2", kind: "subscription", engines: ["claude", "opencode"] } as const;
        const sub = { ...base, source: both };
        expect(engineFor({ ...sub, setting: "opencode", override: null })).toBe("opencode");
        expect(engineFor({ ...sub, setting: "opencode", override: "claude" })).toBe("claude");
        expect(engineFor({ ...sub, setting: "opencode", override: AUTO_ENGINE })).toBe("opencode");
    });

    it("falls back to Automatic when the stored choice no longer fits the pick", () => {
        const both = { key: "account:p2", kind: "subscription", engines: ["claude", "opencode"] } as const;
        const sub = { ...base, source: both };
        expect(engineFor({ ...sub, setting: "codex", override: null })).toBe("claude");
        expect(engineFor({ ...sub, setting: "unknown-cli", override: "gemini" })).toBe("claude");
        expect(engineFor({ ...sub, installed: new Set(["claude"]), setting: "opencode", override: null })).toBe("claude");
        // A key-paid pick as shipped: native whatever is stored.
        expect(engineFor({ ...base, setting: "codex", override: null })).toBe(NATIVE_ENGINE);
    });

    it("never lets a subscription leave its vendor's tool", () => {
        expect(
            engineFor({ source: plan, fallback: "claude", known: KNOWN, installed: null, setting: "opencode", override: NATIVE_ENGINE, enabled: true, nativeReady: true })
        ).toBe("claude");
    });
});

describe("sessionEngineSchema", () => {
    it("accepts engine ids and refuses anything else", () => {
        expect(sessionEngineSchema.parse(" opencode ")).toBe("opencode");
        expect(sessionEngineSchema.safeParse(NATIVE_ENGINE).success).toBe(true);
        expect(sessionEngineSchema.safeParse("").success).toBe(false);
        expect(sessionEngineSchema.safeParse("Claude").success).toBe(false);
        expect(sessionEngineSchema.safeParse("a/b").success).toBe(false);
        expect(sessionEngineSchema.safeParse("x".repeat(41)).success).toBe(false);
    });
});
