import { describe, expect, it } from "vitest";
import { Redactor } from "@/lib/polar/rules/engine";
import { RuleStop } from "@/lib/polar/rules/errors";
import type { Rule } from "@/lib/polar/rules/schema";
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
    rule({ action: "redact", when: { match: "any", conditions: [{ type: "detector", detector } as never] } });

const CASES: Array<[string, Rule, string, string]> = [
    ["card", redact("card"), CARD, "[CARD_1]"],
    ["iban", redact("iban"), IBAN, "[IBAN_1]"],
    ["token", redact("api_token"), TOKEN, "[TOKEN_1]"],
    ["private key", redact("private_key"), PRIVATE_KEY, "[PRIVATE_KEY_1]"],
    ["email", redact("email"), "someone@example.com", "[EMAIL_1]"],
    ["word", rule({ action: "redact", when: contains("Project Falcon") }), "project falcon", "[TEXT_1]"],
    [
        "pattern",
        rule({ action: "redact", when: { match: "any", conditions: [{ type: "regex", pattern: "start.*stop" }] } }),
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
                expect(result.out, `split at ${at}`).toBe(`Here it is: ${placeholder} and that was all.`);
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
