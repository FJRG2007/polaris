import { describe, expect, it } from "vitest";
import type { PolarModelOption } from "@/lib/polar/models";
import { appRulesSchema, readAppRules, withoutGone } from "@/lib/polar/gateway/app-rules";
import { appCatalogue, resolveApp, routesAsUsual, type ResolveAppInput } from "@/lib/polar/gateway/app-resolve";

const WORK = "00000000-0000-4000-8000-000000000001";

function option(provider: string, model: string, vision = false): PolarModelOption {
    return {
        provider,
        providerName: provider,
        model,
        name: model,
        reasoning: false,
        attachment: vision,
        contextTokens: 100_000,
        providerContextTokens: null,
        costInput: null,
        costOutput: null,
        inputs: vision ? ["text", "image"] : ["text"],
        releaseDate: null
    };
}

const catalogue = [
    { provider: "openai", models: [option("openai", "big", true)] },
    { provider: "deepseek", models: [option("deepseek", "chat")] },
    { provider: "other", models: [option("other", "secret")] }
];

const rules = appRulesSchema.parse({
    access: "chosen",
    connections: [{ provider: "deepseek" }, { provider: "openai", keyId: WORK }],
    aliases: [{ name: "report", targets: [{ provider: "openai", model: "big" }] }]
});

function ask(requested: string | string[], over: Partial<ResolveAppInput> = {}) {
    const result = resolveApp({
        rules,
        catalogue,
        held: new Set([WORK]),
        requested,
        needs: { tools: false, vision: false },
        ...over
    });
    return result.ok
        ? result.candidates.map((entry) => `${entry.option.provider}/${entry.option.model}`)
        : result.refusal.kind;
}

describe("an app's choice of model", () => {
    it("follows the app's order for auto and no model", () => {
        for (const id of ["", "auto", "polar/auto"])
            expect(ask(id)).toEqual(["deepseek/chat", "openai/big"]);
    });

    it("allows its own ids, names and lists, and refuses the rest", () => {
        expect(ask("openai/big")).toEqual(["openai/big"]);
        expect(ask("report")).toEqual(["openai/big"]);
        expect(ask(["report", "deepseek/chat"])).toEqual(["openai/big", "deepseek/chat"]);
        expect(ask("other/secret")).toBe("not_allowed");
        expect(ask("nobody/nothing")).toBe("unknown_model");
    });

    it("keeps its own choice when the code may not choose", () => {
        const fixed = { ...rules, codeChooses: false };
        expect(ask("openai/big", { rules: fixed })).toEqual(["deepseek/chat", "openai/big"]);
    });

    it("skips models that cannot take the request", () => {
        expect(ask("auto", { needs: { tools: false, vision: true } })).toEqual(["openai/big"]);
    });

    it("drops a deleted connection and never answers with another", () => {
        expect(ask("auto", { held: new Set() })).toEqual(["deepseek/chat"]);
        const only = { ...rules, connections: [rules.connections[1]!] };
        expect(ask("auto", { rules: only, held: new Set() })).toBe("none_left");
    });

    it("leaves an app with every provider and no order of its own to the usual routing", () => {
        const open = appRulesSchema.parse({ aliases: rules.aliases });
        for (const id of ["", "auto", "openai/big"]) expect(routesAsUsual(open, id)).toBe(true);
        expect(routesAsUsual(open, "Report")).toBe(false);
        expect(routesAsUsual(open, ["openai/big"])).toBe(false);
        expect(routesAsUsual({ ...open, strategy: "cheap" }, "")).toBe(false);
        expect(routesAsUsual(rules, "")).toBe(false);
    });

    it("drops what is gone when it is edited, and never widens", () => {
        const choices = [{ provider: "deepseek", keyId: null, label: "D", models: [{ id: "new", name: "new" }] }];
        expect(withoutGone(rules, choices)).toMatchObject({
            connections: [{ provider: "deepseek", models: null }],
            aliases: []
        });
        const picked = { ...rules, connections: [{ ...rules.connections[0]!, models: ["chat"] }] };
        expect(withoutGone(picked, choices).connections).toEqual([]);
    });

    it("moves past a spent connection, or stops", () => {
        const connections = [
            { ...rules.connections[0]!, dayRequests: 2 },
            rules.connections[1]!
        ];
        const usage = { day: new Map([["deepseek", 2]]), month: new Map(), monthTotal: 2 };
        expect(ask("auto", { rules: { ...rules, connections }, usage })).toEqual(["openai/big"]);
        const stop = { ...rules, connections, atLimit: "stop" as const };
        expect(ask("auto", { rules: stop, usage })).toBe("limit");
    });

    it("lists only what it may use, and closes on rules that no longer read", () => {
        expect(appCatalogue(rules, catalogue).map((entry) => entry.provider)).toEqual([
            "openai",
            "deepseek"
        ]);
        expect(readAppRules({ access: "everything" })).toMatchObject({ access: "chosen" });
        expect(readAppRules(null)).toBeNull();
    });
});
