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
import { hospitalityT, type HospitalityTranslator } from "./i18n";
import { readDiscount, readModifiers } from "./orders";
import { createHash, randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { lineTotal } from "../model/pricing";
import { HospitalityRefusal } from "./outcome";
import { refundTicket } from "../model/refund-ticket";
import type { TicketDocumentInput } from "../model/print-contract";
import type { PrintLine, PrintOrder, TicketWords } from "../model/order-tickets";
import { billTicket, kitchenTicket, receiptTicket, testPage } from "../model/order-tickets";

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
    /** The printer each station's orders print on ("kitchen", "bar"), only the ones still there. */
    readonly stations: Record<string, string>;
    /** Every station a category or product sends its lines to: kitchen and bar first, then the venue's own names. */
    readonly stationNames: string[];
}

type PrinterMap = { till?: string | null; stations?: Record<string, string> };

function printerMap(value: unknown): PrinterMap {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as PrinterMap) : {};
}

function stationMap(map: PrinterMap): Record<string, string> {
    const stations = map.stations;
    if (!stations || typeof stations !== "object" || Array.isArray(stations)) return {};
    return Object.fromEntries(Object.entries(stations).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

/** Kitchen and bar always (the menu offers them), then every other name in use, once, in alphabetical order. */
export function stationNames(used: ReadonlyArray<string | null>): string[] {
    const own = new Set(used.map((name) => name?.trim() ?? "").filter((name) => name !== "" && name !== "kitchen" && name !== "bar"));
    return ["kitchen", "bar", ...[...own].sort((a, b) => a.localeCompare(b))];
}

export async function readVenuePrinting(venueId: string): Promise<VenuePrinting> {
    const [printers, venue, categories, products] = await Promise.all([
        host.receiptPrinters.listPrinters(),
        prisma.hospitalityVenue.findUniqueOrThrow({ where: { id: venueId }, select: { printers: true } }),
        prisma.hospitalityCategory.findMany({ distinct: ["station"], select: { station: true } }),
        prisma.hospitalityProduct.findMany({ where: { station: { not: null } }, distinct: ["station"], select: { station: true } })
    ]);
    const map = printerMap(venue.printers);
    const till = map.till ?? null;
    const known = new Set(printers.map((p) => p.id));
    return {
        printers: printers.map((p) => ({ id: p.id, name: p.name, address: p.address, paper: p.paper, problem: p.problem })),
        till: till && known.has(till) ? till : null,
        stations: Object.fromEntries(Object.entries(stationMap(map)).filter(([, id]) => known.has(id))),
        stationNames: stationNames([...categories, ...products].map((row) => row.station))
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

/** Chooses the printer a station's orders print on (null: that station prints nothing). Keeps the till's. */
export async function setStationPrinter(venueId: string, station: string, printerId: string | null): Promise<void> {
    if (printerId) {
        const known = (await host.receiptPrinters.listPrinters()).some((p) => p.id === printerId);
        if (!known) throw new HospitalityRefusal("print.printerGone");
    }
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({ where: { id: venueId }, select: { printers: true } });
        const map = printerMap(venue.printers);
        const stations = { ...stationMap(map) };
        if (printerId) stations[station] = printerId;
        else delete stations[station];
        await tx.hospitalityVenue.update({ where: { id: venueId }, data: { printers: { ...map, stations } } });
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
function ticketWords(t: HospitalityTranslator): TicketWords {
    return {
        receiptTitle: t("print.order.receiptTitle"),
        billTitle: t("print.order.billTitle"),
        ticket: t("print.order.ticket"),
        date: t("print.refund.date"),
        table: t("print.order.table"),
        covers: t("print.order.covers"),
        waiter: t("print.order.waiter"),
        note: t("print.order.note"),
        paidSoFar: t("print.order.paidSoFar"),
        due: t("print.order.due"),
        discount: t("print.order.discount"),
        rounding: t("print.order.rounding"),
        tax: (rate) => t("print.order.tax", { rate }),
        method: (method) => (["cash", "card", "other", "account"].includes(method) ? t(`pay.methods.${method}` as never) : method),
        course: (course) => (course >= 0 && course <= 3 ? t(`order.courses.${course}` as never) : String(course)),
        seat: (seat) => t("seats.seat", { seat }),
        remake: t("remake.ticket"),
        pickup: t("print.order.pickup"),
        takeaway: t("print.order.takeaway")
    };
}

function ticketLabels(t: HospitalityTranslator) {
    return {
        subtotal: t("print.labels.subtotal"),
        total: t("print.order.total"),
        tip: t("print.labels.tip"),
        change: t("print.labels.change"),
        voided: t("print.labels.voided"),
        taxBase: (rate: string, base: string) => t("print.labels.taxBase", { rate, base })
    };
}

const VENUE_HEADER = { name: true, businessName: true, taxId: true, address: true, currency: true, footer: true, printers: true } as const;

/** A check as the papers print it, with its venue. Another venue's device is answered as if it did not exist. */
async function orderForPrint(orderId: string, actor: Actor) {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: {
            venueId: true, tableId: true, label: true, pickupNo: true, status: true, ticketNo: true, covers: true, waiterName: true, note: true, discount: true, taxIncluded: true, version: true, closedAt: true,
            lines: { select: { id: true, name: true, quantity: true, unitPrice: true, taxRateBp: true, modifiers: true, discount: true, note: true, course: true, station: true, status: true, seat: true, remakeOf: true }, orderBy: { createdAt: "asc" } },
            payments: { select: { method: true, amount: true, rounding: true, tip: true, tendered: true }, orderBy: { createdAt: "asc" } }
        }
    });
    if (!order || (actor.device && actor.venueId !== order.venueId)) throw new HospitalityRefusal("orders.gone");
    const [venue, table] = await Promise.all([
        prisma.hospitalityVenue.findUniqueOrThrow({ where: { id: order.venueId }, select: VENUE_HEADER }),
        order.tableId ? prisma.hospitalityTable.findUnique({ where: { id: order.tableId }, select: { name: true } }) : null
    ]);
    const lines: PrintLine[] = order.lines.map((l) => ({ ...l, modifiers: readModifiers(l.modifiers), discount: readDiscount(l.discount) }));
    const print: PrintOrder = {
        ticketNo: order.ticketNo,
        place: table?.name ?? order.label,
        pickupNo: order.pickupNo,
        covers: order.covers,
        waiterName: order.waiterName,
        note: order.note,
        discount: readDiscount(order.discount),
        taxIncluded: order.taxIncluded,
        lines,
        payments: order.payments
    };
    return { order, venue, print };
}

async function send(printerId: string, document: TicketDocumentInput, t: HospitalityTranslator, key: string): Promise<PrintOutcome> {
    const result = await host.receiptPrinters.printTicket(printerId, document, ticketLabels(t), key);
    if (result.ok) return "printed";
    return result.reason === "busy" ? "busy" : "noPrinter";
}

/**
 * The receipt of a paid check on the till printer. Printed once per check
 * however often it is asked (the key is the check's id); `again` makes a
 * copy, which never opens the drawer.
 */
export async function printReceipt(orderId: string, actor: Actor, again: boolean): Promise<PrintOutcome> {
    const { order, venue, print } = await orderForPrint(orderId, actor);
    if (order.status !== "paid") throw new HospitalityRefusal("print.notPaid");
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), host.i18nRequest.getLocale()]);
    const document = receiptTicket({ venue, order: print, locale, at: order.closedAt ?? new Date(), words: ticketWords(t), kickDrawer: !again });
    return send(till, document, t, again ? `receipt:${orderId}:${randomUUID()}` : `receipt:${orderId}`);
}

/**
 * The bill on the till printer. One copy per state of the check (the key
 * carries its version): asking twice for the same bill prints it once, and a
 * bill asked for after another round prints the new total.
 */
export async function printBill(orderId: string, actor: Actor, again: boolean): Promise<PrintOutcome> {
    const { order, venue, print } = await orderForPrint(orderId, actor);
    if (order.status === "paid" || order.status === "void" || order.status === "walkout") throw new HospitalityRefusal("orders.closed");
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), host.i18nRequest.getLocale()]);
    const document = billTicket({ venue, order: print, locale, at: new Date(), words: ticketWords(t) });
    return send(till, document, t, again ? `bill:${orderId}:${randomUUID()}` : `bill:${orderId}:${order.version}`);
}

/** What a firing printed, per station; empty when no station that got lines has a printer. */
export type KitchenPrint = Record<string, PrintOutcome>;

/**
 * The lines just fired, one order per station on that station's printer. The
 * key is the station and the fired lines, so a retried send prints nothing
 * more; a station with no printer chosen prints nothing (its screen shows it).
 * `again` prints a fresh copy (the waiter's "Print again"), only for the
 * stations in `only` when given.
 */
export async function printKitchen(orderId: string, lineIds: readonly string[], actor: Actor, again = false, only?: readonly string[]): Promise<KitchenPrint> {
    if (lineIds.length === 0) return {};
    const { venue, print } = await orderForPrint(orderId, actor);
    const stations = stationMap(printerMap(venue.printers));
    const fired = new Set(lineIds);
    const byStation = new Map<string, PrintLine[]>();
    for (const line of print.lines) {
        if (!fired.has(line.id) || line.status === "void" || (only && !only.includes(line.station))) continue;
        byStation.set(line.station, [...(byStation.get(line.station) ?? []), line]);
    }
    const outcomes: KitchenPrint = {};
    if (![...byStation.keys()].some((station) => stations[station])) return outcomes;
    const [t, locale] = await Promise.all([hospitalityT(), host.i18nRequest.getLocale()]);
    const words = ticketWords(t);
    for (const [station, lines] of byStation) {
        const printerId = stations[station];
        if (!printerId) continue;
        const stationName = station === "kitchen" || station === "bar" ? t(`stations.${station}`) : station;
        const document = kitchenTicket({ stationName, order: print, lines, locale, at: new Date(), words });
        const ids = lines.map((l) => l.id).sort().join(",");
        const key = `kitchen:${station}:${createHash("sha256").update(ids).digest("hex").slice(0, 40)}${again ? `:${randomUUID()}` : ""}`;
        outcomes[station] = await send(printerId, document, t, key);
    }
    return outcomes;
}

/** The automatic papers (a receipt on paying, an order on firing): best-effort, logged, never thrown. */
export async function quietly<T>(what: string, print: () => Promise<T>): Promise<T | null> {
    try {
        return await print();
    } catch (caught) {
        console.error(`[hospitality] ${what} not printed`, caught instanceof Error ? caught.message : caught);
        return null;
    }
}

/** A test page on one printer, naming it, so the one on the counter is sure to be the one chosen. */
export async function printTestPage(printerId: string): Promise<PrintOutcome> {
    const printer = (await host.receiptPrinters.listPrinters()).find((p) => p.id === printerId);
    if (!printer) throw new HospitalityRefusal("print.printerGone");
    const [t, locale] = await Promise.all([hospitalityT(), host.i18nRequest.getLocale()]);
    const document = testPage({
        printer,
        locale,
        at: new Date(),
        words: {
            title: t("print.test.title"),
            printer: t("print.test.printer"),
            address: t("print.printers.address"),
            paper: t("print.printers.paper"),
            date: t("print.refund.date"),
            works: t("print.test.works"),
            sample: t("print.test.sample")
        }
    });
    return send(printerId, document, t, `test:${randomUUID()}`);
}
