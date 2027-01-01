/**
 * The rule tester's server side: what covers a scope is what it is put to, a wider
 * scope's rules keep their names from whoever cannot open them, and instance-wide scopes
 * stay the operator's.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    scopeType: string;
    scopeId: string;
    [field: string]: unknown;
}

const state = vi.hoisted(() => ({ rows: [] as unknown[], admin: false, asked: [] as string[] }));

vi.mock("@polaris/db", async (original) => ({
    ...(await original<object>()),
    prisma: {
        wafRule: {
            findMany: async ({ where }: { where: { OR: { scopeType: string; scopeId: string }[] } }) =>
                (state.rows as Row[]).filter((row) =>
                    where.OR.some(
                        (each) => each.scopeType === row.scopeType && each.scopeId === row.scopeId
                    )
                )
        },
        wafIpList: { findMany: async () => [{ id: "office", entries: '["203.0.113.0/24"]' }] },
        environment: { findUnique: async () => ({ projectId: "p1" }), count: async () => 1 }
    }
}));
vi.mock("../../src/lib/session", () => ({
    requirePermission: async (permission: string) => {
        state.asked.push(permission);
        return { id: "u1", isAdmin: state.admin };
    }
}));
vi.mock("../../src/lib/ip-location", () => ({
    ensureGeoDatabase: async () => undefined,
    countryOf: (ip: string) => (ip.startsWith("203.") ? "ES" : null),
    asnOf: () => 64500
}));
vi.mock("../../src/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

import { testWafRequestAction } from "../../src/app/(app)/firewall/test-actions";
import { testedAddress, testedHeaders, type WafTestInput } from "../../src/lib/waf-test-schema";

const row = (scopeType: string, scopeId: string, rules: unknown[]): Row => ({
    scopeType,
    scopeId,
    ipAllowlist: "[]",
    ipDenylist: "[]",
    requireLogin: false,
    loginAllowPrincipals: "[]",
    loginDenyPrincipals: "[]",
    browserIntegrity: false,
    sqlInjectionProtection: true,
    xssProtection: true,
    emailObfuscation: true,
    frameProtection: true,
    frameAncestors: "[]",
    frameRules: "[]",
    presets: "[]",
    protections: "{}",
    rules: JSON.stringify(rules)
});
const rule = (name: string, field: string, values: string[], action = "block", more = {}) => ({
    name,
    enabled: true,
    action,
    conditions: [{ field, operator: "equals", values, ...more }]
});
const ask = (over: Partial<WafTestInput> = {}) =>
    testWafRequestAction({
        scopeType: "environment",
        scopeId: "e1",
        url: "https://app.example.com/admin",
        method: "GET",
        ip: "203.0.113.4",
        userAgent: "Mozilla/5.0 Chrome/140",
        headers: "",
        ...over
    });

beforeEach(() => {
    state.rows = [];
    state.admin = false;
    state.asked = [];
});

describe("testing a request", () => {
    it("puts it to the scope and to what is above it, hiding a name that is not the reader's", async () => {
        state.rows = [
            row("global", "", [rule("Secret instance rule", "path", ["/hidden"])]),
            row("project", "p1", [rule("Project rule", "country", ["FR"])]),
            row("environment", "e1", [rule("Mine", "path", ["/admin"])]),
            row("environment", "e2", [rule("Someone else's", "path", ["/admin"], "allow")])
        ];
        const mine = await ask();
        expect(mine.result?.outcome).toBe("block");
        expect(mine.result?.steps.find((step) => step.check === "custom")).toMatchObject({
            ruleName: "Mine"
        });
        const above = await ask({ url: "/hidden" });
        expect(above.result?.outcome).toBe("block");
        expect(JSON.stringify(above)).not.toContain("Secret");
        expect(above.result?.steps.find((step) => step.check === "custom")?.above).toBe(true);
        state.admin = true;
        expect(JSON.stringify(await ask({ url: "/hidden" }))).toContain("Secret instance rule");
    });

    it("answers by country, saved list and header", async () => {
        state.rows = [
            row("environment", "e1", [
                rule("Plan", "header", ["free"], "block", { name: "x-plan" }),
                rule("Office", "ip_list", ["office"], "allow"),
                rule("Spain", "country", ["ES"])
            ])
        ];
        expect((await ask()).result?.outcome).toBe("allow");
        expect((await ask({ headers: "X-Plan: free" })).result?.outcome).toBe("block");
        expect((await ask({ ip: "203.0.114.4" })).result).toMatchObject({
            outcome: "block",
            country: "ES",
            asn: 64500
        });
        expect((await ask({ ip: "198.51.100.4" })).result?.outcome).toBe("allow");
    });

    it("reads the dashboard's own rule alone, and only for the operator", async () => {
        state.rows = [
            row("global", "", [rule("Everywhere", "path", ["/admin"])]),
            row("polaris", "", [])
        ];
        expect((await ask({ scopeType: "polaris", scopeId: "" })).result?.outcome).toBe("allow");
        expect(state.asked).toContain("system.manage");
        expect((await ask({ scopeType: "global", scopeId: "" })).result?.outcome).toBe("block");
    });

    it("refuses what is not a request", async () => {
        for (const over of [{ ip: "nobody" }, { url: "app.example.com" }, { headers: "no colon" }]) {
            expect((await ask(over)).error).toBe("tester.failed");
        }
    });
});

describe("reading the made-up request", () => {
    it("takes a whole address or a path", () => {
        expect(testedAddress("https://App.example.com/a?b=1")).toEqual({
            host: "app.example.com",
            path: "/a",
            query: "b=1"
        });
        expect(testedAddress("/a?b=1")).toEqual({ host: null, path: "/a", query: "b=1" });
        for (const bad of ["", "//elsewhere.example", "javascript:alert(1)", "/a b"])
            expect(testedAddress(bad)).toBeNull();
    });

    it("takes headers one per line", () => {
        expect([...(testedHeaders("A: 1\n\n X-B :2") ?? [["bad", ""]])]).toEqual([["bad", ""]]);
        expect([...(testedHeaders("A: 1\r\nX-B:two: three") ?? [])]).toEqual([
            ["a", "1"],
            ["x-b", "two: three"]
        ]);
    });
});
