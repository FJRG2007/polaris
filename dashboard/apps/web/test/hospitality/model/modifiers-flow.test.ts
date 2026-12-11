/**
 * A steak with its cooking point, two sauces (one free) and a note, followed
 * from the waiter's tap to every paper and screen it reaches: the options are
 * checked and priced from the product, the line comes to whole cents, the
 * kitchen reads the point, the sauces, the removal and the note without
 * prices, the station screen reads the same, and the bill charges exactly
 * what the till showed.
 */

import { describe, expect, it } from "vitest";
import { toggleQuickNote } from "@polaris-app/hospitality/src/model/quick-notes";
import { lineTotal, orderTotals } from "@polaris-app/hospitality/src/model/pricing";
import { chooseModifiers, stationLabels, toggleModifier, type ModifierChoiceGroup } from "@polaris-app/hospitality/src/model/modifiers";
import { billTicket, kitchenTicket, type PrintLine, type PrintOrder, type TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";

const GROUPS: ModifierChoiceGroup[] = [
    { id: "point", name: "Cooking point", min: 1, max: 1, options: [{ id: "rare", name: "Rare", price: 0 }, { id: "medium", name: "Medium", price: 0 }, { id: "well", name: "Well done", price: 0 }] },
    { id: "sauces", name: "Sauces", min: 0, max: 3, free: 1, options: [{ id: "pepper", name: "Pepper sauce", price: 150 }, { id: "blue", name: "Blue cheese", price: 175 }, { id: "aioli", name: "Aioli", price: 50 }] },
    { id: "without", name: "Without", min: 0, max: 2, options: [{ id: "no-onion", name: "Onion", price: 0, remove: true }] }
];

const WORDS: TicketWords = {
    receiptTitle: "RECEIPT", billTitle: "BILL", ticket: "Ticket", date: "Date", table: "Table", covers: "Guests", waiter: "Served by", note: "Note",
    paidSoFar: "Paid so far", due: "Still to pay", discount: "Discount", rounding: "Rounding", tax: (rate) => `VAT ${rate}`, method: (m) => m,
    course: (c) => ["Now", "1st", "2nd"][c] ?? String(c), without: (name) => `No ${name.toLowerCase()}`
};

const AT = new Date("2026-12-07T21:00:00Z");

/** The waiter's taps on the options screen, in order. */
function tap(ids: string[]): string[] {
    return ids.reduce<string[]>((chosen, id) => toggleModifier(GROUPS, chosen, id), []);
}

function steak(modifierIds: string[], quantity: number, note: string): PrintLine {
    const choice = chooseModifiers(GROUPS, modifierIds);
    if (!choice.ok) throw new Error("refused");
    return { id: "l1", name: "Ribeye", quantity, unitPrice: 2290, taxRateBp: 1000, modifiers: choice.modifiers, discount: null, note, course: 1, station: "kitchen", status: "sent" };
}

function order(lines: PrintLine[]): PrintOrder {
    return { ticketNo: null, place: "Table 7", covers: 2, waiterName: "Ana", note: "", discount: null, taxIncluded: true, lines, payments: [] };
}

describe("hospitality modifiers from the tap to the ticket", () => {
    it("keeps Add off until the cooking point is chosen, and swaps it on a second tap", () => {
        expect(chooseModifiers(GROUPS, tap(["pepper"])).ok).toBe(false);
        expect(tap(["rare", "medium"])).toEqual(["medium"]);
        expect(chooseModifiers(GROUPS, tap(["medium"])).ok).toBe(true);
    });

    it("prices the line in whole cents from the product, the first sauce free", () => {
        const line = steak(tap(["medium", "pepper", "blue", "no-onion"]), 2, "");
        // 22.90 + 0 (pepper, the free one) + 1.75 (blue cheese) = 24.65, twice.
        expect(lineTotal(line)).toBe(4930);
        expect(Number.isInteger(lineTotal(line))).toBe(true);
        expect(line.modifiers.find((m) => m.name === "Onion")).toMatchObject({ price: 0, remove: true });
    });

    it("prints the point, the sauces, the removal and the note for the kitchen, with no prices", () => {
        const note = toggleQuickNote("", "To share");
        const lines = [steak(tap(["rare", "aioli", "no-onion"]), 1, note)];
        const doc = kitchenTicket({ stationName: "Kitchen", order: order(lines), lines, locale: "en-US", at: AT, words: WORDS });
        expect(doc.lines?.[0]?.modifiers?.map((m) => m.label)).toEqual(["Rare", "Aioli", "No onion"]);
        expect(doc.lines?.[0]?.modifiers?.every((m) => m.amount === 0)).toBe(true);
        expect(doc.lines?.[0]?.note).toBe("To share");
        expect(doc.lines?.[0]?.total).toBe(0);
    });

    it("shows the station screen the same options as the paper", () => {
        const line = steak(tap(["well", "pepper", "no-onion"]), 1, "");
        expect(stationLabels(line.modifiers, (name) => `No ${name.toLowerCase()}`)).toEqual(["Well done", "Pepper sauce", "No onion"]);
    });

    it("charges on the bill exactly what the till showed", () => {
        const lines = [steak(tap(["medium", "pepper", "blue"]), 2, ""), steak(tap(["rare", "aioli", "blue", "pepper"]), 1, "")];
        const doc = billTicket({ venue: { name: "Bar Sol", businessName: "Sol SL", taxId: "B00000000", address: "Calle Falsa 1", currency: "EUR", footer: "" }, order: order(lines), locale: "en-US", at: AT, words: WORDS });
        expect(doc.totals?.total).toBe(orderTotals(lines).total);
        expect(doc.totals?.total).toBe(lines.reduce((sum, l) => sum + lineTotal(l), 0));
        // The guest sees the point too; only what costs something carries an amount.
        expect(doc.lines?.[0]?.modifiers?.map((m) => [m.label, m.amount])).toEqual([["Medium", 0], ["Pepper sauce", 0], ["Blue cheese", 175]]);
    });
});
