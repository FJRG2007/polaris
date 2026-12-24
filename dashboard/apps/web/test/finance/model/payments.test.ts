/**
 * Finance's third round, the pure parts: merchants read from a statement
 * line, pending payments paid in parts and projected by month, installment
 * plans and what a provider still lends, a statement's closing balance and
 * the adjustment that matches it, splits, the weekend rule of a recurring
 * schedule, recurring patterns found twice, and a wish's purchase spotted
 * among the expenses.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
    knownMerchant,
    knownMerchants,
    simplifyConcept
} from "@polaris-app/finance/src/model/merchants";
import {
    contactMethodInput,
    installmentPlanInput,
    splitInput
} from "@polaris-app/finance/src/model/schemas";
import {
    balanceAdjustment,
    businessDay,
    daysLate,
    duplicatePatterns,
    groupProjection,
    installmentEligibility,
    installmentSchedule,
    pendingState,
    splitAddsUp,
    spotWishPurchase,
    statementClosing
} from "@polaris-app/finance/src/model/payments";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const app = join(__dirname, "../../../../finance");

describe("merchants", () => {
    it("names a well-known merchant from the words its lines carry", () => {
        expect(simplifyConcept("COMPRA TARJ. 4567XXXXXXXX1234 AMZN MKTP ES*2K3AB4")).toBe("Amazon");
        expect(simplifyConcept("PAGO MOVIL EN MERCADONA 12/03")).toBe("Mercadona");
        expect(knownMerchant("SHELLFISH MARKET")).toBeNull();
        expect(knownMerchant("DIA MALAGA 1234")?.name).toBe("Dia");
        expect(knownMerchant("MENU DEL DIA BAR PEPE")).toBeNull();
        expect(knownMerchant("PAYPAL NETFLIX.COM")?.name).toBe("Netflix");
        expect(knownMerchants("Refund from Cofidis Amazon")).toEqual(["Amazon", "Cofidis"]);
    });

    it("strips the bank's prefix, card mask, dates and references from anything else", () => {
        expect(simplifyConcept("COMPRA EN BAR PEPE SL 12/03/2026 *8812")).toBe("Bar Pepe");
        expect(simplifyConcept("RECIBO GIMNASIO CENTRAL")).toBe("Gimnasio Central");
        expect(simplifyConcept("", "")).toBe("");
    });

    it("prefers who the bank said it was", () => {
        expect(simplifyConcept("TRANSFERENCIA 0049 1234", "Maria Lopez")).toBe("Maria Lopez");
    });
});

describe("pending payments", () => {
    it("adds up the parts paid and says when it is settled or late", () => {
        expect(pendingState(10_000, [{ amountCents: 4_000 }], "2026-12-01", "2026-12-10")).toEqual({
            paidCents: 4_000,
            leftCents: 6_000,
            settled: false,
            overdue: true
        });
        expect(
            pendingState(
                10_000,
                [{ amountCents: 6_000 }, { amountCents: 5_000 }],
                null,
                "2026-12-10"
            )
        ).toMatchObject({ leftCents: 0, settled: true, overdue: false });
        expect(daysLate("2026-12-01", "2026-12-10")).toBe(9);
        expect(daysLate(null, "2026-12-10")).toBe(0);
    });

    it("projects what is left month by month, overdue first and undated in this month", () => {
        const months = groupProjection(
            [
                { direction: "out", leftCents: 1_000, dueOn: "2026-10-05" },
                { direction: "in", leftCents: 3_000, dueOn: null },
                { direction: "out", leftCents: 500, dueOn: "2027-01-20" },
                { direction: "out", leftCents: 0, dueOn: "2027-02-01" }
            ],
            "2026-12-10"
        );
        expect(months).toEqual([
            { month: "overdue", inCents: 0, outCents: 1_000, runningCents: -1_000 },
            { month: "2026-12", inCents: 3_000, outCents: 0, runningCents: 2_000 },
            { month: "2027-01", inCents: 0, outCents: 500, runningCents: 1_500 }
        ]);
    });
});

describe("installments", () => {
    it("splits price and fees evenly, the last installment carrying the remainder", () => {
        const schedule = installmentSchedule({
            totalCents: 10_000,
            feeCents: 1,
            installments: 3,
            paidCount: 1,
            cycle: "monthly",
            firstDue: "2026-11-15"
        });
        expect(schedule.perInstallmentCents).toBe(3_333);
        expect(schedule.lastInstallmentCents).toBe(3_335);
        expect(schedule.remaining).toEqual([
            { date: "2026-12-15", cents: 3_333 },
            { date: "2027-01-15", cents: 3_335 }
        ]);
        expect(schedule.outstandingCents).toBe(6_668);
        expect(schedule.nextDue).toBe("2026-12-15");
        expect(
            installmentSchedule({
                totalCents: 100,
                feeCents: 0,
                installments: 2,
                paidCount: 2,
                cycle: "weekly",
                firstDue: "2026-11-15"
            }).finished
        ).toBe(true);
    });

    it("says what stops a provider from splitting a purchase", () => {
        const provider = { limitCents: 50_000, minPurchaseCents: 5_000, maxInstallments: 4 };
        expect(installmentEligibility(provider, 40_000, 20_000, 6)).toEqual({
            availableCents: 10_000,
            problems: ["overLimit", "tooManyInstallments"]
        });
        expect(installmentEligibility(provider, 0, 1_000, 3).problems).toEqual(["belowMinimum"]);
        expect(
            installmentEligibility(
                { limitCents: null, minPurchaseCents: null, maxInstallments: null },
                99_999,
                1,
                12
            )
        ).toEqual({ availableCents: null, problems: [] });
    });

    it("refuses a plan with more paid than it has", () => {
        expect(
            installmentPlanInput.safeParse({
                providerId: "00000000-0000-4000-8000-000000000001",
                concept: "Phone",
                totalCents: 60_000,
                installments: 3,
                paidCount: 4,
                firstDue: "2026-12-01"
            }).success
        ).toBe(false);
    });
});

describe("balances", () => {
    it("reads the closing balance whichever way the file is ordered", () => {
        const lines = [
            { date: "2026-11-01", balanceCents: 1_000 },
            { date: "2026-11-02", balanceCents: null },
            { date: "2026-11-03", balanceCents: 800 }
        ];
        expect(statementClosing(lines)).toEqual({ day: "2026-11-03", cents: 800 });
        expect(statementClosing([...lines].reverse())).toEqual({ day: "2026-11-03", cents: 800 });
        expect(statementClosing([{ date: "2026-11-01", balanceCents: null }])).toBeNull();
    });

    it("books the difference the right way, and nothing when they agree", () => {
        expect(balanceAdjustment(10_000, 12_500)).toEqual({ type: "income", amountCents: 2_500 });
        expect(balanceAdjustment(10_000, 9_000)).toEqual({ type: "expense", amountCents: 1_000 });
        expect(balanceAdjustment(10_000, 10_000)).toBeNull();
    });
});

describe("splits", () => {
    it("needs two or more positive parts adding up to the movement", () => {
        expect(splitAddsUp(10_000, [{ amountCents: 6_000 }, { amountCents: 4_000 }])).toBe(true);
        expect(splitAddsUp(10_000, [{ amountCents: 10_000 }])).toBe(false);
        expect(splitAddsUp(10_000, [{ amountCents: 6_000 }, { amountCents: 3_999 }])).toBe(false);
        expect(splitAddsUp(10_000, [{ amountCents: 10_001 }, { amountCents: -1 }])).toBe(false);
        expect(
            splitInput.safeParse({
                movementId: "00000000-0000-4000-8000-000000000001",
                parts: [{ amountCents: 1 }]
            }).success
        ).toBe(false);
    });
});

describe("recurring schedules", () => {
    it("moves a weekend day to the Monday after or the Friday before", () => {
        // 2026-12-05 is a Saturday, 2026-12-06 a Sunday.
        expect(businessDay("2026-12-05", "next")).toBe("2026-12-07");
        expect(businessDay("2026-12-06", "next")).toBe("2026-12-07");
        expect(businessDay("2026-12-05", "previous")).toBe("2026-12-04");
        expect(businessDay("2026-12-06", "previous")).toBe("2026-12-04");
        expect(businessDay("2026-12-08", "next")).toBe("2026-12-08");
        expect(businessDay("2026-12-05", "none")).toBe("2026-12-05");
    });

    it("finds the same movement found twice, and leaves different ones alone", () => {
        const base = { type: "expense", currency: "EUR", cycle: "monthly" };
        const found = duplicatePatterns([
            { id: "a", concept: "NETFLIX.COM", averageCents: 1_299, ...base },
            { id: "b", concept: "Netflix.com 8829", averageCents: 1_299, ...base },
            { id: "c", concept: "SPOTIFY", averageCents: 1_099, ...base },
            { id: "d", concept: "NETFLIX.COM", averageCents: 1_299, ...base, cycle: "yearly" }
        ]);
        expect(found).toEqual([{ id: "b", duplicateOf: "a" }]);
    });
});

describe("wishlist", () => {
    const expenses = [
        {
            id: "1",
            date: "2026-11-20",
            concept: "AMAZON KINDLE PAPERWHITE",
            amountCents: 16_999,
            currency: "EUR"
        },
        {
            id: "2",
            date: "2026-11-25",
            concept: "KINDLE CASE",
            amountCents: 1_999,
            currency: "EUR"
        },
        {
            id: "3",
            date: "2026-10-01",
            concept: "KINDLE PAPERWHITE",
            amountCents: 16_999,
            currency: "EUR"
        }
    ];

    it("spots the expense that looks like the purchase, near its price and after it was added", () => {
        expect(
            spotWishPurchase(
                {
                    name: "Kindle Paperwhite",
                    currency: "EUR",
                    addedOn: "2026-11-01",
                    priceCents: 17_999
                },
                expenses
            )?.id
        ).toBe("1");
    });

    it("spots nothing in another currency, before it was added, or far from its price", () => {
        expect(
            spotWishPurchase(
                {
                    name: "Kindle Paperwhite",
                    currency: "USD",
                    addedOn: "2026-11-01",
                    priceCents: 17_999
                },
                expenses
            )
        ).toBeNull();
        expect(
            spotWishPurchase(
                {
                    name: "Kindle Paperwhite",
                    currency: "EUR",
                    addedOn: "2026-12-01",
                    priceCents: null
                },
                expenses
            )
        ).toBeNull();
        expect(
            spotWishPurchase(
                {
                    name: "Kindle Paperwhite",
                    currency: "EUR",
                    addedOn: "2026-11-01",
                    priceCents: 90_000
                },
                expenses
            )
        ).toBeNull();
    });
});

describe("payment methods", () => {
    it("takes an IBAN or a handle and refuses one too short to mean anything", () => {
        expect(
            contactMethodInput.safeParse({
                contactId: "00000000-0000-4000-8000-000000000001",
                kind: "iban",
                value: "ES91 2100 0418 4502 0005 1332"
            }).success
        ).toBe(true);
        expect(
            contactMethodInput.safeParse({
                contactId: "00000000-0000-4000-8000-000000000001",
                kind: "bizum",
                value: "6"
            }).success
        ).toBe(false);
    });
});

describe("the manifest", () => {
    const manifest = readAppPackage(join(app, "package.json"));

    it("declares the search providers and the search box's records it answers", () => {
        expect(manifest.polaris.catalog.mcpSearch.map((one: { id: string }) => one.id)).toEqual([
            "finance.movements",
            "finance.accounts"
        ]);
        expect(manifest.polaris.catalog.provides.searchRecords).toBe(true);
    });

    it("offers Polar the budgets, the forecast, pending payments and filing a movement", () => {
        const tools = manifest.polaris.catalog.mcpTools as {
            name: string;
            readOnly: boolean;
            permission: string;
        }[];
        expect(tools.map((tool) => tool.name)).toEqual(
            expect.arrayContaining([
                "finance_budgets",
                "finance_forecast",
                "finance_pending_payments",
                "finance_categorize"
            ])
        );
        const categorize = tools.find((tool) => tool.name === "finance_categorize")!;
        expect(categorize).toMatchObject({ readOnly: false, permission: "finance.manage" });
    });
});
