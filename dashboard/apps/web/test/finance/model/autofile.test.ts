/**
 * Finance filing and pairing on its own, and by hand: rules by who, concept,
 * description and amount with the most specific winning, the built-in table
 * of well-known merchants, the rule form's schema, and pairing two movements
 * as one transfer.
 */

import { describe, expect, it } from "vitest";
import { pairInput, ruleInput } from "@polaris-app/finance/src/model/schemas";
import { manualPairRefusal, rankPairCandidates, type ManualLeg } from "@polaris-app/finance/src/model/pairing";
import { autoCategory, builtinCategoryMap, matchingRules, storedMatchValue, type CategoryRuleLike } from "@polaris-app/finance/src/model/rules";

const rule = (id: string, partial: Partial<CategoryRuleLike> & Pick<CategoryRuleLike, "matchType" | "categoryId">): CategoryRuleLike => ({
    id,
    matchValue: "",
    minCents: null,
    maxCents: null,
    direction: "any",
    origin: "typed",
    ...partial
});

describe("rules", () => {
    it("matches a word in the description, folded, never part of a word", () => {
        const rules = [rule("r1", { matchType: "description", matchValue: storedMatchValue("description", "Parking"), categoryId: "car" })];
        expect(autoCategory({ concept: "PAGO EN PARKING SOL 12/03" }, rules)?.categoryId).toBe("car");
        expect(autoCategory({ concept: "Párking Sol" }, rules)?.categoryId).toBe("car");
        expect(autoCategory({ concept: "PARKINGSOL" }, rules)).toBeNull();
    });

    it("narrows by amount and direction, and an amount-only rule needs a range", () => {
        const rules = [
            rule("small", { matchType: "description", matchValue: "bizum", maxCents: 2000, categoryId: "small" }),
            rule("any", { matchType: "description", matchValue: "bizum", categoryId: "bizum" }),
            rule("big", { matchType: "amount", minCents: 100_000, direction: "in", categoryId: "salary" })
        ];
        expect(autoCategory({ concept: "Bizum de Ana", amountCents: 1500, direction: "in" }, rules)?.categoryId).toBe("small");
        expect(autoCategory({ concept: "Bizum de Ana", amountCents: 2500, direction: "in" }, rules)?.categoryId).toBe("bizum");
        expect(autoCategory({ concept: "Transferencia", amountCents: 150_000, direction: "in" }, rules)?.categoryId).toBe("salary");
        expect(autoCategory({ concept: "Transferencia", amountCents: 150_000, direction: "out" }, rules)).toBeNull();
        expect(autoCategory({ concept: "Transferencia" }, rules)).toBeNull();
    });

    it("puts a typed rule before a learned one, then who before concept before description", () => {
        const rules = [
            rule("learned", { matchType: "merchant", matchValue: "ana lopez", categoryId: "learned", origin: "learned" }),
            rule("description", { matchType: "description", matchValue: "ana", categoryId: "description" }),
            rule("concept", { matchType: "concept", matchValue: "ana", categoryId: "concept" })
        ];
        const order = matchingRules({ concept: "Transferencia a Ana", counterparty: "Ana López" }, rules).map((one) => one.id);
        expect(order).toEqual(["concept", "description", "learned"]);
        expect(autoCategory({ concept: "x", counterparty: "Ana López" }, [rules[0]!])?.ruleId).toBe("learned");
    });

    it("files a well-known merchant under the shelf's own category for it, never income, never one it lacks", () => {
        const builtin = builtinCategoryMap([
            { id: "g", name: "Supermercado", kind: "expense" },
            { id: "s", name: "Suscripciones", kind: "expense" },
            { id: "pay", name: "Groceries", kind: "income" }
        ]);
        expect(autoCategory({ concept: "COMPRA TARJ. MERCADONA VALENCIA", direction: "out" }, [], builtin)).toEqual({ categoryId: "g", ruleId: null, via: "builtin" });
        expect(autoCategory({ concept: "NETFLIX.COM", direction: "out" }, [], builtin)?.categoryId).toBe("s");
        expect(autoCategory({ concept: "MERCADONA devolucion", direction: "in" }, [], builtin)).toBeNull();
        expect(autoCategory({ concept: "RYANAIR", direction: "out" }, [], builtin)).toBeNull();
        // A rule always beats the table.
        expect(autoCategory({ concept: "MERCADONA", direction: "out" }, [rule("r", { matchType: "description", matchValue: "mercadona", categoryId: "home" })], builtin)?.categoryId).toBe("home");
    });

    it("validates the rule form: text for every kind but amount, a range for amount, start before end", () => {
        const base = { categoryId: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f" };
        expect(ruleInput.safeParse({ ...base, matchType: "description", matchValue: "p" }).success).toBe(false);
        expect(ruleInput.safeParse({ ...base, matchType: "description", matchValue: " parking " }).data?.matchValue).toBe("parking");
        expect(ruleInput.safeParse({ ...base, matchType: "amount" }).success).toBe(false);
        expect(ruleInput.safeParse({ ...base, matchType: "amount", matchValue: "ignored", minCents: 100 }).data?.matchValue).toBe("");
        expect(ruleInput.safeParse({ ...base, matchType: "amount", minCents: 500, maxCents: 100 }).success).toBe(false);
    });
});

describe("pairing by hand", () => {
    const leg = (id: string, partial: Partial<ManualLeg>): ManualLeg => ({
        id,
        accountId: "a",
        type: "expense",
        amountCents: 10_000,
        currency: "EUR",
        date: "2026-11-10",
        concept: "",
        transferDirection: null,
        transferGroup: null,
        refunded: false,
        ...partial
    });

    it("pairs money out of one account with money in on another, and says why not otherwise", () => {
        const out = leg("out", {});
        expect(manualPairRefusal(out, leg("in", { accountId: "b", type: "income", amountCents: 9_950 }))).toBeNull();
        expect(manualPairRefusal(out, leg("in", { accountId: "a", type: "income" }))).toBe("transfers.sameAccount");
        expect(manualPairRefusal(out, leg("x", { accountId: "b" }))).toBe("transfers.sameSide");
        expect(manualPairRefusal(out, leg("x", { accountId: "b", type: "income", transferGroup: "g" }))).toBe("transfers.alreadyPaired");
        expect(manualPairRefusal(out, leg("x", { accountId: null, type: "income" }))).toBe("transfers.noAccount");
        // A transfer typed by hand counts by the side it is on.
        expect(manualPairRefusal(out, leg("t", { accountId: "b", type: "transfer", transferDirection: "in" }))).toBeNull();
    });

    it("offers the same amount first, then the closest amount, then the closest day, within ten days", () => {
        const target = leg("out", {});
        const ranked = rankPairCandidates(target, [
            leg("far", { accountId: "b", type: "income", date: "2026-11-25" }),
            leg("close", { accountId: "b", type: "income", amountCents: 9_000, date: "2026-11-10" }),
            leg("exact-late", { accountId: "c", type: "income", date: "2026-11-13" }),
            leg("exact", { accountId: "b", type: "income", date: "2026-11-11" })
        ]);
        expect(ranked.map((one) => one.id)).toEqual(["exact", "exact-late", "close"]);
        expect(pairInput.safeParse({ firstId: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f", secondId: "8f14e45f-ceea-4c6f-a8b1-9a2b3c4d5e6f" }).success).toBe(false);
    });
});
