/**
 * How the rules of several groups combine, and which limits hold a person.
 * The combination is checked over every pair of model rules, not a few of them.
 */

import { describe, expect, it } from "vitest";
import * as rules from "@/lib/polar/company/rules";

const policy = (partial: Partial<rules.Policy>): rules.Policy => ({ ...rules.UNRESTRICTED, ...partial });

const UNIVERSE: [string, string][] = [
    ["openai", "a"],
    ["openai", "b"],
    ["anthropic", "c"],
    ["chatgpt-plan:x", "a"]
];

const PROVIDER_RULES: rules.Policy["providers"][] = [
    null,
    [],
    [{ provider: "openai", models: null }],
    [{ provider: "openai", models: ["a"] }],
    [{ provider: "openai", models: ["b"] }],
    [{ provider: "anthropic", models: ["c"] }],
    [
        { provider: "openai", models: ["a"] },
        { provider: "anthropic", models: null }
    ],
    [{ provider: "chatgpt-plan", models: null }]
];
const POLICIES = PROVIDER_RULES.map((providers) => policy({ providers }));

const allowed = (value: rules.Policy, [provider, model]: [string, string]) =>
    rules.allowsModel(value, provider, model);

describe("effectivePolicy over every pair of model rules", () => {
    it("allows everything with no policy at all", () => {
        expect(rules.effectivePolicy([], [])).toEqual(rules.UNRESTRICTED);
    });

    it("adds two groups up: allowed by either", () => {
        for (const a of POLICIES)
            for (const b of POLICIES)
                for (const pair of UNIVERSE)
                    expect(allowed(rules.effectivePolicy([a, b], []), pair)).toBe(allowed(a, pair) || allowed(b, pair));
    });

    it("never exceeds an organization's policy", () => {
        for (const group of POLICIES)
            for (const ceiling of POLICIES)
                for (const pair of UNIVERSE)
                    expect(allowed(rules.effectivePolicy([group], [ceiling]), pair)).toBe(
                        allowed(group, pair) && allowed(ceiling, pair)
                    );
    });

    it("holds a person under every organization they are in", () => {
        for (const a of POLICIES)
            for (const b of POLICIES)
                for (const pair of UNIVERSE)
                    expect(allowed(rules.effectivePolicy([], [a, b]), pair)).toBe(allowed(a, pair) && allowed(b, pair));
    });

    it("does not depend on the order of the groups", () => {
        for (const a of POLICIES)
            for (const b of POLICIES)
                for (const pair of UNIVERSE)
                    expect(allowed(rules.effectivePolicy([a, b], []), pair)).toBe(
                        allowed(rules.effectivePolicy([b, a], []), pair)
                    );
    });
});

describe("features, agents and thinking", () => {
    it("adds features and agents up and caps them", () => {
        const got = rules.effectivePolicy(
            [policy({ features: ["chat"], agents: ["1"] }), policy({ features: ["voice"], agents: ["2"] })],
            [policy({ features: ["chat", "code"], agents: ["2", "3"] })]
        );
        expect(got.features).toEqual(["chat"]);
        expect(got.agents).toEqual(["2"]);
        expect(rules.allowsAgent(got, "2")).toBe(false);
        expect(rules.allowsAgentsFeature(got)).toBe(false);
    });

    it("takes the most generous group effort and the lowest ceiling", () => {
        const groups = [policy({ maxEffort: "fast" }), policy({ maxEffort: "deep" })];
        expect(rules.effectivePolicy(groups, []).maxEffort).toBe("deep");
        expect(rules.effectivePolicy(groups, [policy({ maxEffort: "balanced" })]).maxEffort).toBe("balanced");
        expect(rules.effectivePolicy([policy({})], []).maxEffort).toBeNull();
        expect(rules.capEffort("max", "balanced")).toBe("balanced");
        expect(rules.capEffort("fast", "balanced")).toBe("fast");
    });
});

const limit = (partial: Partial<rules.Limit>): rules.Limit => ({
    id: "l",
    scopeType: "team",
    scopeId: "t",
    provider: "",
    model: "",
    metric: "usd",
    period: "month",
    amount: 10,
    ...partial
});

describe("applicableLimits", () => {
    it("takes the most generous group limit per kind, and the person's own over it", () => {
        const rows = [limit({ id: "a", amount: 10 }), limit({ id: "b", scopeType: "role", amount: 30 })];
        expect(rules.applicableLimits(rows).map((row) => row.id)).toEqual(["b"]);
        const own = limit({ id: "c", scopeType: "user", amount: 5 });
        expect(rules.applicableLimits([...rows, own]).map((row) => row.id)).toEqual(["c"]);
        expect(rules.applicableLimits([own, ...rows]).map((row) => row.id)).toEqual(["c"]);
    });

    it("keeps the organization's limit whatever else holds", () => {
        const rows = [
            limit({ id: "org", scopeType: "org", amount: 1 }),
            limit({ id: "user", scopeType: "user", amount: 500 }),
            limit({ id: "other", metric: "tokens" })
        ];
        expect(rules.applicableLimits(rows).map((row) => row.id)).toEqual(["org", "user", "other"]);
    });

    it("covers its provider, its model, and a plan account of its provider", () => {
        expect(rules.limitCovers(limit({}), "openai", "a")).toBe(true);
        expect(rules.limitCovers(limit({ provider: "openai", model: "a" }), "openai", "b")).toBe(false);
        expect(rules.limitCovers(limit({ provider: "chatgpt-plan" }), "chatgpt-plan:x", "a")).toBe(true);
    });

    it("starts periods on the calendar, weeks on Monday, in UTC", () => {
        const now = new Date("2027-01-03T23:00:00Z");
        expect(rules.periodStart("day", now).toISOString()).toBe("2027-01-03T00:00:00.000Z");
        expect(rules.periodStart("week", now).toISOString()).toBe("2026-12-28T00:00:00.000Z");
        expect(rules.periodStart("month", now).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    });
});

describe("blocked sites", () => {
    const policy = (blockedSites?: string[]) => ({ ...rules.UNRESTRICTED, ...(blockedSites ? { blockedSites } : {}) });

    it("adds up across groups and the organization", () => {
        const found = rules.effectivePolicy([policy(["a.com"]), policy()], [policy(["b.com"])]);
        expect(found.blockedSites).toEqual(["a.com", "b.com"]);
    });

    it("covers a site and its subdomains, not a look-alike", () => {
        expect(rules.siteBlocked(["a.com"], "www.A.com:443")).toBe(true);
        expect(rules.siteBlocked(["a.com"], "nota.com")).toBe(false);
        expect(rules.siteBlocked(["*."], "x.org")).toBe(true);
    });
});
