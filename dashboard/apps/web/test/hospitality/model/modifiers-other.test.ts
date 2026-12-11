/**
 * An "Other" option: the waiter types a few words, the line is refused without
 * them, and they reach the kitchen ticket, the screen and a repeated round.
 */

import { describe, expect, it } from "vitest";
import * as print from "@polaris/core/receipt-print";
import { repeatRound } from "@polaris-app/hospitality/src/model/rounds";
import { addLinesInput } from "@polaris-app/hospitality/src/model/order-schemas";
import { kitchenTicket, type PrintLine, type TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";
import { OTHER_TEXT_MAX, chooseModifiers, guestGroups, modifierLabel, otherText, stationLabels, type ModifierChoiceGroup } from "@polaris-app/hospitality/src/model/modifiers";

const groups: ModifierChoiceGroup[] = [
    {
        id: "point",
        name: "Cooking point",
        min: 1,
        max: 1,
        options: [
            { id: "rare", name: "Rare", price: 0 },
            { id: "other", name: "Other", price: 0, other: true }
        ]
    }
];

const without = (name: string) => `No ${name}`;

describe("otherText", () => {
    it("trims, folds spaces and caps the typed words", () => {
        expect(otherText("  extra   crispy ")).toBe("extra crispy");
        expect(otherText("x".repeat(200))).toHaveLength(OTHER_TEXT_MAX);
        expect(otherText(42)).toBe("");
    });
});

describe("chooseModifiers with Other", () => {
    it("refuses an Other with no words and names it", () => {
        expect(chooseModifiers(groups, ["other"])).toEqual({ ok: false, groupId: "point", missingText: "other" });
        expect(chooseModifiers(groups, ["other"], undefined, { other: "   " })).toMatchObject({ ok: false, missingText: "other" });
    });

    it("keeps the words on the chosen option and ignores text for any other", () => {
        expect(chooseModifiers(groups, ["other"], undefined, { other: " well done, no pink " })).toEqual({ ok: true, modifiers: [{ id: "other", name: "Other", price: 0, text: "well done, no pink" }] });
        expect(chooseModifiers(groups, ["rare"], undefined, { rare: "ignored" })).toEqual({ ok: true, modifiers: [{ id: "rare", name: "Rare", price: 0 }] });
    });
});

describe("labels", () => {
    it("reads Name: words on a ticket and on a station", () => {
        expect(modifierLabel({ name: "Other", text: "extra crispy" }, without)).toBe("Other: extra crispy");
        expect(stationLabels([{ name: "Other", price: 0, text: "extra crispy" }, { name: "Onion", remove: true }, { name: "Rare" }], without)).toEqual(["Other: extra crispy", "No Onion", "Rare"]);
    });
});

describe("guestGroups", () => {
    it("never offers Other on a guest's phone", () => {
        expect(guestGroups(groups)[0]?.options.map((o) => o.id)).toEqual(["rare"]);
    });
});

describe("addLinesInput", () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const base = { orderId: uuid(1), lines: [{ id: uuid(2), productId: uuid(3), quantity: 1, modifierIds: ["other"] }] };
    const withTexts = (modifierTexts: unknown) => ({ ...base, lines: [{ ...base.lines[0], modifierTexts }] });

    it("takes the words by option id, trimmed, and a line without them", () => {
        expect(addLinesInput.parse(withTexts({ other: "  extra crispy " })).lines[0]?.modifierTexts).toEqual({ other: "extra crispy" });
        expect(addLinesInput.parse(base).lines[0]?.modifierTexts).toBeUndefined();
    });

    it("refuses words too long, empty, or too many of them", () => {
        expect(addLinesInput.safeParse(withTexts({ other: "x".repeat(OTHER_TEXT_MAX + 1) })).success).toBe(false);
        expect(addLinesInput.safeParse(withTexts({ other: "  " })).success).toBe(false);
        expect(addLinesInput.safeParse(withTexts(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`o${i}`, "x"])))).success).toBe(false);
    });
});

describe("repeatRound with Other", () => {
    const steak = { id: "steak", available: true, modifiers: groups };
    const fired = (modifiers: { name: string; text?: string }[]) => [{ productId: "steak", quantity: 1, course: 0, note: "", status: "sent", sentAt: "2026-12-07T20:00:00.000Z", modifiers }];

    it("brings the Other back with its words", () => {
        const { lines } = repeatRound(fired([{ name: "Other", text: "extra crispy" }]), [steak]);
        expect(lines[0]).toMatchObject({ modifierIds: ["other"], modifierTexts: { other: "extra crispy" } });
    });

    it("leaves an Other stored without words for the waiter to pick", () => {
        const { lines } = repeatRound(fired([{ name: "Other" }]), [steak]);
        expect(lines[0]?.modifierIds).toEqual([]);
        expect(lines[0]?.modifierTexts).toBeUndefined();
    });
});

describe("kitchen ticket", () => {
    const words = { receiptTitle: "", billTitle: "", ticket: "Ticket", date: "Date", table: "Table", covers: "Guests", waiter: "Served by", note: "Note", paidSoFar: "", due: "", discount: "", rounding: "", tax: (r: string) => r, method: (m: string) => m, course: (c: number) => String(c) } as TicketWords;
    const line: PrintLine = { id: "l1", name: "Steak", quantity: 1, unitPrice: 1800, taxRateBp: 1000, modifiers: [{ id: "other", name: "Other", price: 0, text: "extra crispy" }], discount: null, note: "", course: 0, station: "kitchen", status: "sent" };

    it("prints the typed words under the dish", () => {
        const doc = kitchenTicket({ stationName: "Kitchen", order: { ticketNo: "T1", place: "Table 4", covers: 2, waiterName: "Ana", note: "", discount: null, taxIncluded: true, lines: [line], payments: [] }, lines: [line], locale: "en-US", at: new Date("2026-12-07T21:00:00Z"), words });
        expect(print.ticketDocumentSchema.parse(doc).lines[0]?.modifiers).toEqual([{ label: "Other: extra crispy", amount: 0 }]);
    });
});
