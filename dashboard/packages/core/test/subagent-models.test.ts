import { describe, expect, it } from "vitest";
import * as core from "../src/index.js";

const {
    DEFAULT_ENIGMA,
    DEFAULT_SUBAGENT_MODELS,
    ROLE_TIERS,
    checkTranslation,
    enigmaRoutesSubagents,
    icuSignature,
    keySetFaults,
    lengthBudget,
    modelForRole,
    nativeRoleModels,
    parseEnigmaSettings,
    parseSubagentModels,
    resolveEnigma,
    subagentDefinitionFiles,
    subagentEnv,
    tierOfModel,
    translateWithEscalation
} = core;

describe("role table", () => {
    it("sends reading to the cheap tier, building to the middle and planning to the strong", () => {
        expect(ROLE_TIERS.explore).toBe("haiku");
        expect(ROLE_TIERS.implement).toBe("sonnet");
        expect(ROLE_TIERS.plan).toBe("opus");
        expect(ROLE_TIERS.translate).toBe("haiku");
    });

    it("never runs a role above its session", () => {
        expect(modelForRole("plan", "claude-opus-4")).toBe("opus");
        expect(modelForRole("plan", "claude-sonnet-4")).toBe("inherit");
        expect(modelForRole("implement", "claude-haiku-4")).toBe("inherit");
        expect(modelForRole("explore", "claude-haiku-4")).toBe("haiku");
    });

    it("keeps the role's tier when the session model names no tier", () => {
        expect(tierOfModel("gpt-5")).toBeNull();
        expect(modelForRole("plan", "gpt-5")).toBe("opus");
        expect(modelForRole("plan", null)).toBe("opus");
    });
});

describe("stored settings", () => {
    it("defaults to by task and works with nothing stored", () => {
        expect(DEFAULT_ENIGMA.subagentModels).toEqual(DEFAULT_SUBAGENT_MODELS);
        expect(resolveEnigma().subagentModels.mode).toBe("task");
    });

    it("reads a stored value and drops what it cannot read", () => {
        expect(parseSubagentModels({ mode: "one", model: " sonnet " })).toEqual({ mode: "one", model: "sonnet" });
        expect(parseSubagentModels({ mode: "one", model: "bad\nid" })).toEqual({ mode: "one", model: "" });
        expect(parseSubagentModels({ mode: "nope" })).toBeNull();
        expect(parseSubagentModels("x")).toBeNull();
    });

    it("resolves nearest tier first", () => {
        const user = parseEnigmaSettings(JSON.stringify({ subagentModels: { mode: "one", model: "haiku" } }));
        const instance = parseEnigmaSettings(JSON.stringify({ subagentModels: { mode: "task", model: "" } }));
        expect(resolveEnigma(user, instance).subagentModels).toEqual({ mode: "one", model: "haiku" });
        expect(resolveEnigma(null, instance).subagentModels.mode).toBe("task");
    });
});

describe("environment and definitions", () => {
    it("forces one model in one mode and sets nothing otherwise", () => {
        expect(subagentEnv({ mode: "one", model: "haiku" })).toEqual({
            CLAUDE_CODE_SUBAGENT_MODEL: "haiku",
            CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1"
        });
        expect(subagentEnv({ mode: "one", model: "" })).toEqual({});
        expect(subagentEnv(DEFAULT_SUBAGENT_MODELS)).toEqual({});
    });

    it("renders one definition per role with the model in the frontmatter", () => {
        const files = subagentDefinitionFiles(DEFAULT_SUBAGENT_MODELS, "claude-opus-4");
        expect(Object.keys(files).sort()).toEqual([
            ".claude/agents/polaris-explorer.md",
            ".claude/agents/polaris-implementer.md",
            ".claude/agents/polaris-planner.md"
        ]);
        expect(files[".claude/agents/polaris-explorer.md"]).toMatch(/^---\nname: polaris-explorer\n[\s\S]*\nmodel: haiku\n---\n/);
        expect(files[".claude/agents/polaris-implementer.md"]).toContain("model: sonnet\n");
        expect(files[".claude/agents/polaris-planner.md"]).toContain("model: opus\n");
    });

    it("inherits where the session model is cheaper than the role", () => {
        const files = subagentDefinitionFiles(DEFAULT_SUBAGENT_MODELS, "claude-sonnet-4");
        expect(files[".claude/agents/polaris-planner.md"]).toContain("model: inherit\n");
        expect(files[".claude/agents/polaris-implementer.md"]).toContain("model: sonnet\n");
    });

    it("writes no definitions when pinned", () => {
        expect(subagentDefinitionFiles({ mode: "one", model: "haiku" }, null)).toEqual({});
    });
});

describe("native agent", () => {
    it("pins every type in one mode", () => {
        expect(nativeRoleModels({ mode: "one", model: "m-1" }, "m-2")).toEqual({
            Explore: "m-1",
            Plan: "m-1",
            "general-purpose": "m-1"
        });
    });

    it("sends only exploring to the cheaper sibling by task, and nothing without one", () => {
        expect(nativeRoleModels(DEFAULT_SUBAGENT_MODELS, "provider/small")).toEqual({ Explore: "provider/small" });
        expect(nativeRoleModels(DEFAULT_SUBAGENT_MODELS, null)).toEqual({});
        expect(nativeRoleModels(DEFAULT_SUBAGENT_MODELS, "bad id")).toEqual({});
    });
});

describe("enigma deferral", () => {
    it("defers only when enabled and the key is set and not off", () => {
        const base = { enabled: true, config: {} as Record<string, string> };
        expect(enigmaRoutesSubagents(base)).toBe(false);
        expect(enigmaRoutesSubagents({ ...base, config: { "subagent-models": "auto" } })).toBe(true);
        expect(enigmaRoutesSubagents({ ...base, config: { "subagent-models": "off" } })).toBe(false);
        expect(enigmaRoutesSubagents({ enabled: false, config: { "subagent-models": "auto" } })).toBe(false);
    });
});

describe("icuSignature", () => {
    it("matches the same arguments in any order", () => {
        expect(icuSignature("Hi {name}, {count} left")).toEqual(icuSignature("{count} quedan, hola {name}"));
    });

    it("sees a changed or missing argument", () => {
        expect(icuSignature("Hi {name}")).not.toEqual(icuSignature("Hi {nombre}"));
        expect(icuSignature("{n, number}")).not.toEqual(icuSignature("{n}"));
    });

    it("keeps plural branches and nested arguments", () => {
        const en = "{n, plural, one {# file by {who}} other {# files by {who}}}";
        const es = "{n, plural, one {# archivo de {who}} other {# archivos de {who}}}";
        expect(icuSignature(en)).toEqual(icuSignature(es));
        expect(icuSignature(en)).not.toEqual(icuSignature("{n, plural, other {# archivos de {who}}}"));
    });

    it("is null when braces do not balance", () => {
        expect(icuSignature("Hi {name")).toBeNull();
        expect(icuSignature("Hi name}")).toBeNull();
    });

    it("ignores quoted braces", () => {
        expect(icuSignature("Use '{' to open")).toEqual([]);
    });
});

describe("checkTranslation", () => {
    const pair = (source: string, target: string) => ({ key: "k", source, target });

    it("passes a faithful translation", () => {
        expect(checkTranslation(pair("Save {name}", "Guardar {name}"))).toEqual([]);
    });

    it("flags each fault", () => {
        expect(checkTranslation(pair("Save", " "))).toEqual(["empty"]);
        expect(checkTranslation(pair("Save {name}", "Guardar {nombre}"))).toContain("placeholders");
        expect(checkTranslation(pair("Save {name}", "Guardar {name"))).toContain("icu");
        expect(checkTranslation(pair("Save", "Guardar todos los cambios ahora mismo"))).toContain("length");
        expect(checkTranslation(pair("Save changes", "Save changes"))).toContain("untranslated");
    });

    it("lets a kept term and a letterless source through", () => {
        expect(checkTranslation(pair("Polaris", "Polaris"), true)).toEqual([]);
        expect(checkTranslation(pair("12:00", "12:00"))).toEqual([]);
    });

    it("gives the same room as the lengths test", () => {
        expect(lengthBudget(4)).toBe(7);
        expect(lengthBudget(40)).toBe(50);
    });
});

describe("keySetFaults", () => {
    it("reports missing and extra keys", () => {
        expect(keySetFaults({ a: "1", b: "2" }, { b: "x", c: "y" })).toEqual({ missing: ["a"], extra: ["c"] });
    });
});

describe("translateWithEscalation", () => {
    const items = [
        { key: "a", source: "Save {name}" },
        { key: "b", source: "Open settings" },
        { key: "c", source: "Delete" }
    ];

    it("keeps passing items on the cheap model and re-runs only the failures on the strong one", async () => {
        const calls: { model: string; keys: string[] }[] = [];
        const result = await translateWithEscalation({
            items,
            cheapModel: "cheap",
            strongModel: "strong",
            translate: async (batch, model) => {
                calls.push({ model, keys: batch.map((item) => item.key) });
                const good: Record<string, string> = { a: "Guardar {name}", b: "Abrir ajustes", c: "Eliminar" };
                if (model === "cheap") return { ...good, a: "Guardar {nombre}" };
                return good;
            }
        });
        expect(calls).toEqual([
            { model: "cheap", keys: ["a", "b", "c"] },
            { model: "strong", keys: ["a"] }
        ]);
        expect(result.items.map((item) => [item.key, item.model, item.escalated])).toEqual([
            ["a", "strong", true],
            ["b", "cheap", false],
            ["c", "cheap", false]
        ]);
        expect(result.items.every((item) => item.faults.length === 0)).toBe(true);
        expect(result.missing).toEqual([]);
    });

    it("reports a failure on the strong model instead of passing it off", async () => {
        const result = await translateWithEscalation({
            items: [{ key: "a", source: "Save {name}" }],
            cheapModel: "cheap",
            strongModel: "strong",
            translate: async () => ({ a: "Guardar" })
        });
        expect(result.items[0]).toMatchObject({ model: "strong", escalated: true, faults: ["placeholders"] });
    });

    it("treats a missing answer as empty and escalates it", async () => {
        const result = await translateWithEscalation({
            items: [{ key: "a", source: "Delete" }],
            cheapModel: "cheap",
            strongModel: "strong",
            translate: async (_batch, model) => (model === "cheap" ? {} : { a: "Eliminar" })
        });
        expect(result.items[0]).toMatchObject({ text: "Eliminar", model: "strong", faults: [] });
    });

    it("does not call the strong model when every item passes", async () => {
        let calls = 0;
        await translateWithEscalation({
            items: [{ key: "a", source: "Delete" }],
            cheapModel: "cheap",
            strongModel: "strong",
            translate: async () => {
                calls++;
                return { a: "Eliminar" };
            }
        });
        expect(calls).toBe(1);
    });
});
