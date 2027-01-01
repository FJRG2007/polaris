/**
 * What checking one request may cost: shared by every rule and every text of
 * it, and running out is a rule failing closed, never a rule not matching.
 */

import { contains, rule } from "./fixtures";
import { describe, expect, it } from "vitest";
import { checkPrompt } from "@/lib/polar/rules/prompt";
import { StreamGuard } from "@/lib/polar/rules/stream";
import type { Definition } from "@/lib/polar/rules/schema";
import { decide, Redactor, type Facts } from "@/lib/polar/rules/engine";
import { PatternBudgetError, SafeRegex, StepBudget } from "@/lib/polar/rules/regex";

const regex = (
    pattern: string,
    match: Definition["when"]["match"] = "any"
): Definition["when"] => ({
    match,
    conditions: [{ type: "regex", pattern }]
});
const facts = (text: string, budget: StepBudget): Facts => ({
    phase: "prompt",
    provider: "p",
    model: "m",
    text,
    now: new Date(0),
    budget
});
const TEXT = "nothing of interest here ".repeat(40);

describe("the budget of a request", () => {
    it("is spent by every rule and every text, not given to each", () => {
        const budget = new StepBudget();
        const before = budget.left;
        const watch = () => rule({ action: "log", when: regex("fal+con") });
        decide([watch()], facts(TEXT, budget));
        const once = before - budget.left;
        expect(once).toBeGreaterThan(0);
        decide([watch(), watch()], facts(TEXT, budget));
        expect(before - budget.left).toBe(once * 3);
    });

    it("running out closes, whatever the condition asks", () => {
        for (const match of ["any", "all", "none"] as const) {
            const block = rule({ action: "block", when: regex("fal+con", match) });
            expect(decide([block], facts(TEXT, new StepBudget(5))).block, match).toBe(block);
        }
        expect(() => new SafeRegex("fal+con").matches(TEXT, new StepBudget(5))).toThrow(
            PatternBudgetError
        );
    });

    it("running out in an allow lets nothing past the rules after it", () => {
        const allow = rule({ action: "allow", when: regex("fal+con") });
        const block = rule({ action: "block", when: contains("interest") });
        expect(decide([allow, block], facts(TEXT, new StepBudget(5))).block).toBe(block);
        expect(decide([allow, block], facts(`${TEXT} falcon`, new StepBudget())).block).toBeNull();
    });

    it("refuses a long conversation once its one allowance is spent", async () => {
        const rules = [rule({ action: "block", when: regex("(a|b|ab)*c{20}") })];
        const prompt = Array.from({ length: 50 }, () => ({
            role: "user" as const,
            content: [{ type: "text" as const, text: "ab".repeat(2000) }]
        }));
        const budget = new StepBudget(100_000);
        const call = { provider: "p", model: "m", cost: null, size: 0, now: new Date(0), budget };
        const outcome = await checkPrompt(rules, prompt, call, new Redactor());
        expect(outcome.block).toBe(rules[0]);
        // Each of the 50 may overrun by the step it stops at, never by a text.
        expect(budget.left).toBeGreaterThan(-100_000);
    });

    it("gives other requests their turn between texts", async () => {
        const budget = new StepBudget();
        let other = false;
        setImmediate(() => (other = true));
        const until = performance.now() + 30;
        while (performance.now() < until);
        await budget.breathe();
        expect(other).toBe(true);
    });

    it("lasts a long answer read piece by piece", () => {
        const guard = new StreamGuard(
            [rule({ action: "block", when: regex("fal+con") })],
            {
                phase: "answer",
                provider: "p",
                model: "m",
                now: new Date(0),
                budget: new StepBudget()
            },
            new Redactor()
        );
        let out = "";
        for (let piece = 0; piece < 3000; piece++) out += guard.push("ordinary words ");
        expect((out + guard.flush()).length).toBe(3000 * 15);
    });
});
