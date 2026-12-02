/**
 * Remembered category choices. A rule is keyed by the merchant (the
 * counterparty, folded) when the line names one, else by the concept's
 * identity - its wording minus the digits and month names that change every
 * cycle - so next month's payroll line inherits this month's category. A rule
 * always beats a guess; a category picked by hand is never overwritten.
 * Ported from the source app's `lib/category-rules.ts`. Pure and client-safe.
 */

import { foldText } from "./text";
import { conceptIdentityKey } from "./concept";

export interface CategoryRuleKey {
    readonly matchType: "merchant" | "concept";
    readonly matchValue: string;
}

export interface CategoryRuleLike extends CategoryRuleKey {
    readonly categoryId: string;
}

/** The key a movement is remembered under, or null when it names nothing to remember. */
export function ruleKeyFor(concept: string, counterparty = ""): CategoryRuleKey | null {
    const merchant = foldText(counterparty).replace(/\s+/g, " ").trim();
    if (merchant.length >= 2) return { matchType: "merchant", matchValue: merchant };
    const key = conceptIdentityKey(concept);
    return key ? { matchType: "concept", matchValue: key } : null;
}

/** The category a stored rule gives this movement, or null when none covers it. */
export function applyRules(concept: string, counterparty: string, rules: readonly CategoryRuleLike[]): string | null {
    if (rules.length === 0) return null;
    const merchant = ruleKeyFor("", counterparty);
    if (merchant) {
        const hit = rules.find((rule) => rule.matchType === "merchant" && rule.matchValue === merchant.matchValue);
        if (hit) return hit.categoryId;
    }
    const identity = conceptIdentityKey(concept);
    if (identity) {
        const hit = rules.find((rule) => rule.matchType === "concept" && rule.matchValue === identity);
        if (hit) return hit.categoryId;
        // A rule written by hand ("netflix") files every concept that contains it as a word.
        const folded = ` ${identity} `;
        const contained = rules.find((rule) => rule.matchType === "concept" && rule.matchValue.length >= 3 && folded.includes(` ${rule.matchValue} `));
        if (contained) return contained.categoryId;
    }
    return null;
}
