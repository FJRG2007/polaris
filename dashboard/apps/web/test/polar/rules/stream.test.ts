import { describe, expect, it } from "vitest";
import { Redactor } from "@/lib/polar/rules/engine";
import { RuleStop } from "@/lib/polar/rules/errors";
import type { Rule } from "@/lib/polar/rules/schema";
import { StepBudget } from "@/lib/polar/rules/regex";
import { StreamGuard } from "@/lib/polar/rules/stream";
import { CARD, contains, IBAN, PRIVATE_KEY, rule, TOKEN } from "./fixtures";

const FACTS = { phase: "answer" as const, provider: "p", model: "m", now: new Date(0) };

/** What went out, and whether it ended in a block. */
function play(rules: Rule[], pieces: string[]): { out: string; blocked: boolean } {
    const guard = new StreamGuard(rules, FACTS, new Redactor());
    let out = "";
    try {
        for (const piece of pieces) out += guard.push(piece);
        return { out: out + guard.flush(), blocked: false };
    } catch (error) {
        if (!(error instanceof RuleStop)) throw error;
        return { out, blocked: true };
    }
}

const redact = (detector: string) =>
    rule({
        action: "redact",
        when: { match: "any", conditions: [{ type: "detector", detector } as never] }
    });

const CASES: Array<[string, Rule, string, string]> = [
    ["card", redact("card"), CARD, "[CARD_1]"],
    ["iban", redact("iban"), IBAN, "[IBAN_1]"],
    ["token", redact("api_token"), TOKEN, "[TOKEN_1]"],
    ["private key", redact("private_key"), PRIVATE_KEY, "[PRIVATE_KEY_1]"],
    ["email", redact("email"), "someone@example.com", "[EMAIL_1]"],
    [
        "word",
        rule({ action: "redact", when: contains("Project Falcon") }),
        "project falcon",
        "[TEXT_1]"
    ],
    [
        "pattern",
        rule({
            action: "redact",
            when: { match: "any", conditions: [{ type: "regex", pattern: "start.*stop" }] }
        }),
        "start and then stop",
        "[MATCH_1]"
    ]
];

describe("a match split across pieces", () => {
    for (const [name, one, secret, placeholder] of CASES) {
        const text = `Here it is: ${secret} and that was all.`;

        it(`is redacted at every split (${name})`, () => {
            for (let at = 0; at <= text.length; at++) {
                const result = play([one], [text.slice(0, at), text.slice(at)]);
                expect(result.out, `split at ${at}`).toBe(
                    `Here it is: ${placeholder} and that was all.`
                );
            }
        });

        it(`is redacted one character at a time (${name})`, () => {
            expect(play([one], [...text]).out).toBe(`Here it is: ${placeholder} and that was all.`);
        });

        it(`blocks before any of it gets out (${name})`, () => {
            const block = rule({ ...one.definition, action: "block" });
            for (let at = 0; at <= text.length; at++) {
                const result = play([block], [text.slice(0, at), text.slice(at)]);
                expect(result.blocked, `split at ${at}`).toBe(true);
                expect("Here it is: ").toContain(result.out);
            }
            const single = play([block], [...text]);
            expect(single.blocked).toBe(true);
            expect("Here it is: ").toContain(single.out);
        });
    }

    it("lets ordinary text through as it arrives", () => {
        const guard = new StreamGuard([redact("card")], FACTS, new Redactor());
        expect(guard.push("Hello there, ")).toBe("Hello there, ");
    });

    it("holds the whole answer for a rule only the whole answer settles", () => {
        const none = rule({
            action: "block",
            when: { match: "none", conditions: [{ type: "contains", values: ["source:"] }] }
        });
        const guard = new StreamGuard([none], FACTS, new Redactor());
        expect(guard.push("An answer with its ")).toBe("");
        expect(guard.push("source: here")).toBe("");
        expect(guard.flush()).toBe("An answer with its source: here");
    });
});

describe("a long answer arriving four characters at a time", () => {
    const when = (match: "any" | "all" | "none", ...patterns: string[]) => ({
        match,
        conditions: patterns.map((pattern) => ({ type: "regex" as const, pattern }))
    });
    const block = (...args: Parameters<typeof when>) =>
        rule({ action: "block", when: when(...args) });

    /** What goes out of an answer, with one request's allowance to read it. */
    function answer(rules: Rule[], text: string): { out: string; blocked: boolean } {
        const guard = new StreamGuard(
            rules,
            { ...FACTS, budget: new StepBudget() },
            new Redactor()
        );
        let out = "";
        try {
            for (let at = 0; at < text.length; at += 4) out += guard.push(text.slice(at, at + 4));
            return { out: out + guard.flush(), blocked: false };
        } catch (error) {
            if (!(error instanceof RuleStop)) throw error;
            return { out, blocked: true };
        }
    }

    const prose = "source: ordinary words, and nothing in them to stop. "
        .repeat(2000)
        .slice(0, 100_000);
    const HARMLESS: Array<[string, Rule[]]> = [
        ["a rule that needs the whole text", [block("all", "\\bsecret\\b", "ACME-\\d+")]],
        ["a rule on what is missing", [block("none", "source:")]],
        ["a match left open from the start", [block("any", "source.*(?:foo|bar|baz)\\s+\\w+")]],
        [
            "many patterns at once",
            Array.from({ length: 5 }, (_, at) => block("any", `(?:foo|bar)${at}\\s+\\w+`))
        ]
    ];
    for (const [name, rules] of HARMLESS) {
        it(`is let through when it is harmless (${name})`, () => {
            const result = answer(rules, prose);
            expect(result.blocked).toBe(false);
            expect(result.out === prose).toBe(true);
        });
    }

    it("is still refused by a rule that needed all of it", () => {
        const both = block("all", "falcon", "ACME-\\d+");
        expect(answer([both], `falcon ${prose} ACME-7`)).toEqual({ out: "", blocked: true });
    });

    it("saves nothing it did not use for a later pattern", () => {
        const budget = new StepBudget();
        const before = budget.left;
        const guard = new StreamGuard(
            [block("any", "fal+con")],
            { ...FACTS, budget },
            new Redactor()
        );
        for (let piece = 0; piece < 100; piece++) guard.push("ordinary words ");
        guard.flush();
        expect(budget.left).toBe(before);
    });

    it("is refused when its pattern blows up", () => {
        const costly = block("any", "[ab]{0,450}[ab]{0,450}[ab]{0,450}[ab]{0,450}c");
        expect(answer([costly], "ab".repeat(50_000)).blocked).toBe(true);
    });
});
