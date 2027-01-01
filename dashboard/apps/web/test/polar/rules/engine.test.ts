import { describe, expect, it } from "vitest";
import { definitionSchema } from "@/lib/polar/rules/schema";
import { PatternError, SafeRegex } from "@/lib/polar/rules/regex";
import { detect, mask, type DetectorId } from "@/lib/polar/rules/detectors";
import { CARD, contains, DNI, IBAN, PRIVATE_KEY, rule, TOKEN } from "./fixtures";
import {
    applicable,
    decide,
    globMatches,
    holds,
    Redactor,
    targetsOf,
    type Facts,
    type Subject
} from "@/lib/polar/rules/engine";

const facts = (text: string, more: Partial<Facts> = {}): Facts => ({
    phase: "prompt",
    provider: "openai",
    model: "m",
    text,
    now: new Date("2026-03-02T23:30:00Z"),
    ...more
});
const found = (id: DetectorId, text: string) =>
    detect(id, text).map((span) => text.slice(span.start, span.end));

describe("detectors", () => {
    it("finds what passes its checksum and leaves what does not", () => {
        expect(found("card", `pay ${CARD} now`)).toEqual([CARD]);
        expect(found("card", "pay 4111 1111 1111 1112 now")).toEqual([]);
        expect(found("iban", `to ${IBAN} OK THANKS`)).toEqual([IBAN]);
        expect(found("iban", "to ES00 2100 0418 4502 0005 1332")).toEqual([]);
        expect(found("es_id", `dni ${DNI}, nie X1234567L, bad 12345678A`)).toEqual([
            DNI,
            "X1234567L"
        ]);
        expect(found("email", "write to someone@example.com.")).toEqual(["someone@example.com"]);
        expect(found("phone", "call +34 600 000 000 or 612345678")).toEqual([
            "+34 600 000 000",
            "612345678"
        ]);
        expect(found("api_token", `key=${TOKEN}`)).toEqual([TOKEN]);
        expect(found("private_key", `a\n${PRIVATE_KEY}\nb`)).toEqual([PRIVATE_KEY]);
    });

    it("never shows enough of a match to use it", () => {
        expect(mask(CARD, "card")).toBe("•••• 1111");
        expect(mask(TOKEN, "api_token")).not.toContain("000000");
        expect(mask("someone@example.com", "email")).not.toContain("someone");
    });
});

describe("safe patterns", () => {
    const all = (source: string, text: string) =>
        new SafeRegex(source).matches(text).map((s) => text.slice(s.start, s.end));

    it("matches as a regular expression does", () => {
        expect(all("a+b", "xaaab aab")).toEqual(["aaab", "aab"]);
        expect(all("\\bcat\\b", "cat concat cat.")).toEqual(["cat", "cat"]);
        expect(all("^DROP (TABLE|DATABASE)$", "DROP TABLE\nDROP x")).toEqual(["DROP TABLE"]);
        expect(all("[^0-9\\s]{2,3}", "12 abcd 3")).toEqual(["abc"]);
    });

    it("stays fast on a pattern that hangs a backtracking engine", () => {
        const started = Date.now();
        expect(all("(a+)+$", `${"a".repeat(5000)}!`)).toEqual([]);
        expect(Date.now() - started).toBeLessThan(5000);
    });

    it("refuses what it cannot run safely", () => {
        expect(() => new SafeRegex("(a)\\1")).toThrow(PatternError);
        expect(() => new SafeRegex("(?=a)")).toThrow(PatternError);
        expect(() => new SafeRegex("(")).toThrow(PatternError);
        expect(() => new SafeRegex("a{100000}")).toThrow(PatternError);
        expect(
            definitionSchema.safeParse({
                phases: ["prompt"],
                providers: [],
                models: [],
                action: "block",
                when: { match: "all", conditions: [{ type: "regex", pattern: "(?!x)" }] }
            }).success
        ).toBe(false);
    });

    it("says where an unfinished match begins", () => {
        const pattern = new SafeRegex("secret-\\d{3}");
        expect(pattern.pendingFrom("the secr")).toBe(4);
        expect(pattern.pendingFrom("the secret-12")).toBe(4);
        expect(pattern.pendingFrom("nothing here ")).toBe(13);
    });
});

describe("conditions", () => {
    it("combine with all, any and none", () => {
        const when = (match: "all" | "any" | "none") => ({
            match,
            conditions: [
                { type: "contains" as const, values: ["alpha"] },
                { type: "contains" as const, values: ["beta"] }
            ]
        });
        expect(holds(when("all"), facts("ALPHA")).holds).toBe(false);
        expect(holds(when("any"), facts("ALPHA")).holds).toBe(true);
        expect(holds(when("none"), facts("gamma")).holds).toBe(true);
        expect(holds(when("none"), facts("beta")).holds).toBe(false);
    });

    it("read tool names, hosts, paths, size, cost and the hour", () => {
        const one = (condition: never, more: Partial<Facts> = {}) =>
            holds(condition, facts("abc", more)).holds;
        expect(
            one({ type: "tool", names: ["server_*"] } as never, { toolName: "server_command" })
        ).toBe(true);
        const target = { type: "target", hosts: ["*.example.com"], paths: ["/etc/"] } as never;
        expect(one(target, { args: { url: "https://api.example.com/x" } })).toBe(true);
        expect(one(target, { args: { command: "cat /etc/passwd" } })).toBe(true);
        expect(one(target, { args: { url: "https://example.org/" } })).toBe(false);
        expect(targetsOf({ a: "curl evil.example.net" }).hosts).toContain("evil.example.net");
        expect(one({ type: "size", over: 2 } as never)).toBe(true);
        expect(one({ type: "cost", over: 1 } as never, { cost: 2 })).toBe(true);
        expect(one({ type: "cost", over: 1 } as never, { cost: null })).toBe(false);
        // Over midnight, on the rule's own clock.
        expect(
            one({ type: "time", from: "22:00", to: "06:00", days: [], zone: "UTC" } as never)
        ).toBe(true);
        expect(
            one({ type: "time", from: "22:00", to: "06:00", days: [2], zone: "UTC" } as never)
        ).toBe(false);
        expect(globMatches("a*b*c", "a-b-c")).toBe(true);
    });
});

describe("precedence", () => {
    const subject: Subject = {
        userId: "me",
        orgIds: ["o1"],
        teamIds: ["t1"],
        apiKeyId: null,
        agentId: null
    };
    const run = (rules: ReturnType<typeof rule>[], text = "secret") =>
        decide(applicable(rules, subject, "openai", "m"), facts(text));

    it("lets the first deciding rule of a list win", () => {
        const allow = rule({ action: "allow", when: contains("secret") }, { position: 1 });
        const block = rule({ action: "block", when: contains("secret") }, { position: 2 });
        expect(run([block, allow]).block).toBeNull();
    });

    it("never lets a lower list loosen a higher one", () => {
        const block = rule({ action: "block", when: contains("secret") });
        const orgAllow = rule(
            { action: "allow", when: contains("secret") },
            { level: "org", ownerId: "o1" }
        );
        const mine = rule(
            { action: "allow", when: contains("secret") },
            { level: "user", ownerId: "me" }
        );
        expect(run([mine, orgAllow, block]).block?.id).toBe(block.id);
        // A higher allow ends only its own list, so a lower one can still be stricter.
        const top = rule({ action: "allow", when: contains("secret") });
        const stricter = rule(
            { action: "block", when: contains("secret") },
            { level: "user", ownerId: "me" }
        );
        expect(run([top, stricter]).block?.id).toBe(stricter.id);
    });

    it("carries on past redact and log, and only records a watching rule", () => {
        const redact = rule({ action: "redact", when: contains("secret") }, { position: 1 });
        const watching = rule(
            { action: "block", when: contains("secret") },
            { position: 2, mode: "monitor" }
        );
        const log = rule({ action: "log", when: contains("secret") }, { position: 3 });
        const decision = run([redact, watching, log]);
        expect(decision.block).toBeNull();
        expect(decision.redactions).toHaveLength(1);
        expect(decision.matched.map((entry) => entry.watching)).toEqual([false, true, false]);
    });

    it("applies only to the people, lists, providers and models named", () => {
        const who = { teams: [], users: [], apiKeys: ["k1"], agents: [] };
        const rules = [
            rule({ action: "block", who }),
            rule({ action: "block" }, { level: "org", ownerId: "other" }),
            rule({ action: "block" }, { level: "user", ownerId: "someone" }),
            rule({ action: "block", providers: ["anthropic"] }),
            rule({ action: "block", models: ["x"] }),
            rule({ action: "block" }, { mode: "off" })
        ];
        expect(applicable(rules, subject, "openai", "m")).toEqual([]);
        expect(applicable(rules, { ...subject, apiKeyId: "k1" }, "openai", "m")).toHaveLength(1);
        const team = rule({
            action: "block",
            who: { teams: ["t1"], users: [], apiKeys: [], agents: [] }
        });
        expect(applicable([team], subject, "openai", "m")).toHaveLength(1);
    });
});

describe("placeholders", () => {
    it("are the same for the same value and put back only when the rule says so", () => {
        const redactor = new Redactor();
        const hit = (start: number, end: number, restore = true) => ({
            start,
            end,
            label: "CARD",
            detector: null,
            restore
        });
        expect(redactor.apply("aa bb aa", [hit(0, 2), hit(3, 5, false), hit(6, 8)])).toBe(
            "[CARD_1] [CARD_2] [CARD_1]"
        );
        expect(redactor.restore("[CARD_1] [CARD_2]")).toBe("aa [CARD_2]");
    });
});
