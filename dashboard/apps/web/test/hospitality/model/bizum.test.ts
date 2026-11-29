/**
 * Bizum as a tender: the pay, refund and settle inputs take it, the Z keeps it
 * on its own row and out of the cash drawer, a refund of a Bizum payment can
 * only go back by Bizum, and every paper names it "Bizum" (the printer
 * contract carries it as "other" with that label). All in whole cents.
 */

import { describe, expect, it } from "vitest";
import * as print from "@polaris/core/receipt-print";
import { shiftReport } from "@polaris-app/hospitality/src/model/cash";
import { refundable } from "@polaris-app/hospitality/src/model/refunds";
import enUS from "@polaris-app/hospitality/messages/en-US/hospitality.json";
import esES from "@polaris-app/hospitality/messages/es-ES/hospitality.json";
import { refundTicket } from "@polaris-app/hospitality/src/model/refund-ticket";
import { receiptTicket, shiftTicket, type TicketWords } from "@polaris-app/hospitality/src/model/order-tickets";
import { methodKey, offersBizum, payInput, refundInput, settleInput } from "@polaris-app/hospitality/src/model/till-schemas";

const ID = "4f8b2a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const ORDER = "5a9c3b4f-2d3e-4f60-9bac-1d2e3f4a5b6c";
const say = (key: string, values?: Record<string, string | number>) => `${key}${values ? ` ${JSON.stringify(values)}` : ""}`;
const venue = { name: "Bar Ana", businessName: "", taxId: "", address: "", currency: "EUR", footer: "" };

describe("Bizum tender", () => {
    it("is taken by the pay, refund and settle inputs, with a tip and no cash handed", () => {
        const pay = payInput.parse({ orderId: ORDER, payments: [{ id: ID, method: "bizum", amount: 2350, tip: 150 }] });
        expect(pay.payments[0]).toMatchObject({ method: "bizum", amount: 2350, tip: 150, tendered: 0, accountId: null });
        expect(refundInput.parse({ id: ID, orderId: ORDER, method: "bizum", amount: 500, reason: "Wrong dish" }).method).toBe("bizum");
        expect(settleInput.parse({ id: ID, accountId: ORDER, method: "bizum", amount: 1000 }).method).toBe("bizum");
        // A Bizum payment never names a tab.
        expect(payInput.safeParse({ orderId: ORDER, payments: [{ id: ID, method: "bizum", amount: 100, accountId: ORDER }] }).success).toBe(false);
    });

    it("has its own Z row, stays out of the drawer and splits with cash and card in exact cents", () => {
        const payments = [
            { method: "cash", amount: 1001, tip: 0, rounding: 0 },
            { method: "bizum", amount: 1001, tip: 99, rounding: 0 },
            { method: "card", amount: 999, tip: 0, rounding: 0 }
        ];
        const orders = [{ status: "paid", total: 3001, discounts: 0, covers: 3, lines: [{ name: "Menu", quantity: 3, total: 3001, taxRateBp: 1000 }] }];
        const report = shiftReport({ float: 5000, orders, payments, moves: [], refunds: [{ method: "bizum", amount: 301 }] });
        expect(report.byMethod.find((m) => m.method === "bizum")).toEqual({ method: "bizum", amount: 1001, count: 1 });
        expect(report.byMethod.reduce((s, m) => s + m.amount, 0)).toBe(report.sales);
        expect(report.expected).toBe(5000 + 1001);
        const paper = print.ticketDocumentSchema.parse(shiftTicket({ venue, locale: "es-ES", report, shift: { zNumber: 1, openedAt: new Date(0), closedAt: new Date(1), openedByName: "Ana", closedByName: "Ana", counted: 6001, expected: report.expected }, carried: { count: 0, due: 0 }, copy: false, say }));
        expect(paper.rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ label: "pay.methods.bizum", amount: 1001 }),
            expect.objectContaining({ label: 'till.refunds {"method":"pay.methods.bizum"}', amount: -301 })
        ]));
    });

    it("is given back only by Bizum, never from the cash or the card", () => {
        const left = refundable([{ method: "bizum", amount: 2000 }, { method: "cash", amount: 500 }], [{ method: "bizum", amount: 750 }]);
        expect(left).toEqual(expect.arrayContaining([{ method: "bizum", accountId: null, amount: 1250, tip: 0 }, { method: "cash", accountId: null, amount: 500, tip: 0 }]));
        expect(left.find((r) => r.method === "card")).toBeUndefined();
    });

    it("is named Bizum on the receipt and the refund slip", () => {
        const words = { method: (m: string) => (m === "bizum" ? "Bizum" : m) } as unknown as TicketWords;
        const order = { ticketNo: "T1", place: "4", covers: 1, waiterName: "Ana", note: "", discount: null, taxIncluded: true, lines: [{ id: "l1", name: "Caña", quantity: 1, unitPrice: 250, taxRateBp: 1000, modifiers: [], discount: null, note: "", course: 0, station: "bar", status: "sent" }], payments: [{ method: "bizum", amount: 250, rounding: 0, tip: 50, tendered: null }] };
        const receipt = print.ticketDocumentSchema.parse(receiptTicket({ venue, order: order as never, locale: "es-ES", at: new Date(0), words: { ...words, receiptTitle: "R", billTitle: "B", ticket: "T", date: "D", table: "M", covers: "C", waiter: "W", note: "N", paidSoFar: "P", due: "D", discount: "D", rounding: "R", tax: (r) => r, course: (c) => String(c) }, kickDrawer: true }));
        expect(receipt.payments).toEqual([{ method: "other", label: "Bizum", amount: 300 }]);
        // Bizum never opens the cash drawer.
        expect(receipt.openDrawer).toBe(false);
        const slip = refundTicket({
            venue,
            order: { ticketNo: "T1", place: "4" },
            refund: { amount: 250, reason: "Frío", byName: "Ana", approvedByName: "Luis", confirmation: "", createdAt: new Date(0) },
            lines: [],
            locale: "es-ES",
            words: { title: "Devolución", ofTicket: "De", date: "Fecha", by: "Por", approvedBy: "Aprobó", unconfirmed: "Sin confirmar", reason: "Motivo", amountLine: "Importe", method: "Bizum" }
        } as never);
        expect(print.ticketDocumentSchema.parse(slip).payments).toEqual([{ method: "other", label: "Bizum", amount: -250 }]);
    });

    it("has a label in every language and is offered in Spain or where no country was set", () => {
        expect(enUS.pay.methods.bizum).toBe("Bizum");
        expect(esES.pay.methods.bizum).toBe("Bizum");
        expect(esES.pay.bizum).toContain("{amount}");
        expect(methodKey("bizum")).toBe("bizum");
        expect(methodKey("voucher")).toBe("other");
        expect([offersBizum("ES"), offersBizum("ES-CN"), offersBizum(""), offersBizum("es"), offersBizum("FR"), offersBizum("US")]).toEqual([true, true, true, true, false, false]);
    });
});
