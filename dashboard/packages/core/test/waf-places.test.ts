/**
 * The fields that need to know something the request does not say - its country, its
 * network, a saved list - and the two headers a rule can read by name.
 */

import { describe, expect, it } from "vitest";
import { compileIpSet } from "../src/ip-set.js";
import { buildWafIntel, indexWafIntel } from "../src/waf-intel.js";
import { conditionHolds, type WafRequestFacts } from "../src/waf-rules.js";
import { wafConditionSchema, type WafCondition } from "../src/schemas/deploy.js";
import { foldWafValues, parseWafExpression, renderWafExpression } from "../src/waf-expression.js";

const from = (country: string | null, asn: number | null = null): WafRequestFacts => ({
    ip: "203.0.113.4",
    country: () => country,
    asn: () => asn,
    onList: (id) => (id === "office" ? true : id === "blocked" ? false : null),
    header: (name) => (name === "x-plan" ? "gold" : undefined),
    referer: "https://Example.com/page"
});
const test = (field: string, operator: string, values: string[], name?: string) =>
    wafConditionSchema.parse({ field, operator, values, ...(name ? { name } : {}) }) as WafCondition;

describe("a saved list of addresses", () => {
    it("holds single addresses, ranges and both families", () => {
        const set = compileIpSet(["10.0.0.0/8", "203.0.113.4", "2001:db8::/32", "10.1.0.0/16", "nonsense"]);
        expect(set.size).toBe(4);
        for (const ip of ["10.255.255.255", "203.0.113.4", "2001:db8:1::9", "::ffff:10.0.0.1"]) {
            expect(set.has(ip), ip).toBe(true);
        }
        for (const ip of ["11.0.0.0", "9.255.255.255", "203.0.113.5", "2001:db9::", "nonsense", ""]) {
            expect(set.has(ip), ip).toBe(false);
        }
    });

    it("joins neighbours without swallowing what is between two ranges", () => {
        const set = compileIpSet(["10.0.2.0/24", "10.0.0.0/24", "10.0.1.0/24", "10.0.4.0/24"]);
        expect(set.has("10.0.1.7")).toBe(true);
        expect(set.has("10.0.3.7")).toBe(false);
        expect(set.has("10.0.4.7")).toBe(true);
    });

    it("answers from a long list without walking it", () => {
        const many = Array.from({ length: 50_000 }, (_, i) => `100.${i >> 16}.${(i >> 8) & 255}.${i & 255}`);
        const set = compileIpSet(many.filter((_, i) => i % 2 === 0));
        const started = performance.now();
        for (let i = 0; i < 10_000; i++) set.has(many[i]!);
        expect(performance.now() - started).toBeLessThan(1000);
        expect(set.has("100.0.0.2")).toBe(true);
        expect(set.has("100.0.0.3")).toBe(false);
    });

    it("travels in the snapshot, and a list that is gone says so", () => {
        const index = indexWafIntel(
            JSON.parse(JSON.stringify(buildWafIntel([], 1, [], [["office", ["10.0.0.0/8"]]])))
        );
        expect(index.onList("office", "10.1.1.1")).toBe(true);
        expect(index.onList("office", "11.1.1.1")).toBe(false);
        expect(index.onList("other", "10.1.1.1")).toBeNull();
        expect(indexWafIntel({ v: 1, at: 1, ips: {}, cidrs: [], moved: {} }).onList("office", "10.1.1.1")).toBeNull();
    });
});

describe("rules that ask where an address is", () => {
    it("match a country and a network whichever way they are written", () => {
        expect(conditionHolds(test("country", "equals", ["es", "FR"]), from("ES"))).toBe(true);
        expect(conditionHolds(test("country", "not_equals", ["ES"]), from("ES"))).toBe(false);
        expect(conditionHolds(test("country", "not_equals", ["ES"]), from("US"))).toBe(true);
        expect(conditionHolds(test("asn", "equals", ["AS64500"]), from(null, 64500))).toBe(true);
        expect(conditionHolds(test("asn", "equals", ["6450"]), from(null, 64500))).toBe(false);
    });

    it("hold in neither direction when the answer is not known", () => {
        for (const operator of ["equals", "not_equals"]) {
            expect(conditionHolds(test("country", operator, ["ES"]), from(null))).toBe(false);
            expect(conditionHolds(test("asn", operator, ["64500"]), from(null))).toBe(false);
            expect(conditionHolds(test("country", operator, ["ES"]), { ip: "203.0.113.4" })).toBe(false);
            expect(conditionHolds(test("ip_list", operator, ["deleted"]), from(null))).toBe(false);
        }
    });

    it("read a list, and refuse nobody through one that was deleted", () => {
        expect(conditionHolds(test("ip_list", "equals", ["office"]), from(null))).toBe(true);
        expect(conditionHolds(test("ip_list", "equals", ["blocked"]), from(null))).toBe(false);
        expect(conditionHolds(test("ip_list", "not_equals", ["blocked"]), from(null))).toBe(true);
        expect(conditionHolds(test("ip_list", "not_equals", ["blocked", "deleted"]), from(null))).toBe(false);
    });

    it("read the page that linked here and any header by name", () => {
        expect(conditionHolds(test("referer", "contains", ["EXAMPLE.com"]), from(null))).toBe(true);
        expect(conditionHolds(test("header", "equals", ["gold"], "X-Plan"), from(null))).toBe(true);
        expect(conditionHolds(test("header", "not_equals", ["gold"], "x-other"), from(null))).toBe(false);
    });
});

describe("what may be saved", () => {
    it.each([
        [{ field: "country", operator: "equals", values: ["Spain"] }],
        [{ field: "country", operator: "contains", values: ["ES"] }],
        [{ field: "asn", operator: "equals", values: ["ACME"] }],
        [{ field: "header", operator: "equals", values: ["1"] }],
        [{ field: "path", operator: "equals", values: ["/"], name: "x-a" }],
        [{ field: "header", operator: "equals", values: ["1"], name: "bad name" }]
    ])("refuses %j", (condition) => {
        expect(wafConditionSchema.safeParse(condition).success).toBe(false);
    });

    it("still takes every rule saved before these fields existed", () => {
        expect(wafConditionSchema.safeParse({ field: "ip", operator: "contains", values: ["10.0.0.1"] }).success).toBe(
            true
        );
        expect(wafConditionSchema.safeParse({ field: "path", operator: "contains", values: ["/x"] }).success).toBe(true);
    });
});

describe("as an expression", () => {
    it("comes back as the same rule", () => {
        const conditions = [
            test("country", "equals", ["ES", "FR"]),
            test("asn", "equals", ["64500"]),
            test("header", "contains", ['a "quoted" one'], "x-plan"),
            test("ip_list", "equals", ["office"]),
            test("referer", "starts_with", ["https://example.com"])
        ];
        const text = renderWafExpression(conditions);
        expect(text).toContain('http.request.headers["x-plan"] contains');
        const parsed = parseWafExpression(text);
        expect(parsed.ok && foldWafValues(parsed.conditions)).toEqual(conditions);
    });

    it("keeps two headers apart when folding", () => {
        const parsed = parseWafExpression('http.request.headers["a"] eq "1" or http.request.headers["b"] eq "1"');
        expect(parsed.ok && foldWafValues(parsed.conditions)[0]).toMatchObject({ match: "any" });
    });

    it.each(['http.request.headers eq "1"', 'http.request.headers["a" eq "1"', 'http.request.headers[] eq "1"'])(
        "says what is missing in %s",
        (text) => expect(parseWafExpression(text)).toMatchObject({ ok: false })
    );
});
