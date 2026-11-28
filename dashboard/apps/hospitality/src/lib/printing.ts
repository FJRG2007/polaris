/**
 * Tickets on paper: the venue's printers and what Hospitality prints on them.
 *
 * The printers themselves (address, paper, queue) belong to the dashboard's
 * printer layer, reached through the app host; the venue only stores which of
 * them is its till's (`HospitalityVenue.printers.till`). A refund prints its
 * slip on the till printer as soon as it is given - one slip per refund, a
 * retried request never prints a second (the job key is the refund's id) -
 * and "Print again" asks for a fresh copy on purpose.
 *
 * Printing never fails the step it follows: the money went back whether or
 * not the paper came out, and the screen says when it did not.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { Actor } from "./audit";
import { hospitalityT } from "./i18n";
import { readDiscount } from "./orders";
import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { lineTotal } from "../model/pricing";
import { HospitalityRefusal } from "./outcome";
import { refundTicket } from "../model/refund-ticket";

export interface PrinterView {
    readonly id: string;
    readonly name: string;
    readonly address: string;
    readonly paper: string;
    readonly problem: string | null;
}

export interface VenuePrinting {
    readonly printers: PrinterView[];
    /** The till's printer id, null when none is chosen (or the one chosen is gone). */
    readonly till: string | null;
}

type PrinterMap = { till?: string | null; stations?: Record<string, string> };

function printerMap(value: unknown): PrinterMap {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as PrinterMap) : {};
}

export async function readVenuePrinting(venueId: string): Promise<VenuePrinting> {
    const [printers, venue] = await Promise.all([
        host.receiptPrinters.listPrinters(),
        prisma.hospitalityVenue.findUniqueOrThrow({ where: { id: venueId }, select: { printers: true } })
    ]);
    const till = printerMap(venue.printers).till ?? null;
    return {
        printers: printers.map((p) => ({ id: p.id, name: p.name, address: p.address, paper: p.paper, problem: p.problem })),
        till: till && printers.some((p) => p.id === till) ? till : null
    };
}

export async function addPrinter(input: { name: string; address: string; paper: "58" | "76" | "80" }): Promise<PrinterView> {
    const saved = await host.receiptPrinters.savePrinter({ name: input.name, address: input.address, paper: input.paper, role: "receipt" });
    return { id: saved.id, name: saved.name, address: saved.address, paper: saved.paper, problem: saved.problem };
}

export async function removePrinter(id: string): Promise<void> {
    await host.receiptPrinters.removePrinter(id);
}

/** Chooses the till's printer (null: none). Keeps the stations' choices. */
export async function setTillPrinter(venueId: string, printerId: string | null): Promise<void> {
    if (printerId) {
        const known = (await host.receiptPrinters.listPrinters()).some((p) => p.id === printerId);
        if (!known) throw new HospitalityRefusal("print.printerGone");
    }
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({ where: { id: venueId }, select: { printers: true } });
        await tx.hospitalityVenue.update({ where: { id: venueId }, data: { printers: { ...printerMap(venue.printers), till: printerId } } });
    });
}

export type PrintOutcome = "printed" | "noPrinter" | "busy";

/**
 * Prints a refund's slip on the till printer. `again` makes a new copy; without
 * it, a second call for the same refund prints nothing more.
 */
export async function printRefund(refundId: string, actor: Actor, again: boolean): Promise<PrintOutcome> {
    const refund = await prisma.hospitalityRefund.findUnique({
        where: { id: refundId },
        select: {
            kind: true, method: true, amount: true, reason: true, byName: true, approvedByName: true, confirmation: true, createdAt: true, lineIds: true,
            order: { select: { venueId: true, ticketNo: true, lines: { select: { id: true, name: true, quantity: true, unitPrice: true, modifiers: true, discount: true, status: true } } } }
        }
    });
    if (!refund || refund.kind !== "refund") throw new HospitalityRefusal("print.notFound");
    if (actor.device && actor.venueId !== refund.order.venueId) throw new HospitalityRefusal("print.notFound");
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: refund.order.venueId },
        select: { name: true, businessName: true, taxId: true, address: true, currency: true, footer: true, printers: true }
    });
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), host.i18nRequest.getLocale()]);
    const given = new Set(refund.lineIds);
    const lines = refund.order.lines
        .filter((l) => given.has(l.id))
        .map((l) => ({
            name: l.name,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            total: lineTotal({ ...l, modifiers: Array.isArray(l.modifiers) ? (l.modifiers as never) : [], discount: readDiscount(l.discount) })
        }));
    const document = refundTicket({
        venue,
        order: { ticketNo: refund.order.ticketNo },
        refund,
        lines,
        locale,
        words: {
            title: t("print.refund.title"),
            ofTicket: t("print.refund.ofTicket"),
            date: t("print.refund.date"),
            by: t("print.refund.by"),
            approvedBy: t("print.refund.approvedBy"),
            unconfirmed: t("print.refund.unconfirmed"),
            reason: t("print.refund.reason"),
            amountLine: t("print.refund.amountLine"),
            method: t(`pay.methods.${refund.method}` as never)
        }
    });
    const labels = {
        subtotal: t("print.labels.subtotal"),
        total: t("print.refund.total"),
        tip: t("print.labels.tip"),
        change: t("print.labels.change"),
        voided: t("print.labels.voided"),
        taxBase: (rate: string, base: string) => t("print.labels.taxBase", { rate, base })
    };
    const key = again ? `refund:${refundId}:${randomUUID()}` : `refund:${refundId}`;
    const result = await host.receiptPrinters.printTicket(till, document, labels, key);
    if (result.ok) return "printed";
    return result.reason === "busy" ? "busy" : "noPrinter";
}

/** The automatic slip after a refund: best-effort, logged, never thrown. */
export async function printRefundQuietly(refundId: string, actor: Actor): Promise<PrintOutcome | null> {
    try {
        return await printRefund(refundId, actor, false);
    } catch (caught) {
        console.error("[hospitality] refund slip not printed", caught instanceof Error ? caught.message : caught);
        return null;
    }
}
