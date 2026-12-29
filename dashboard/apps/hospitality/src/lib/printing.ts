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
 * A printer can have a backup (`printers.backup[printerId]`): a paper the
 * usual printer cannot take - it reports a problem (low paper still prints),
 * it was removed, its queue is full - goes to the backup, and the screen says
 * so. The printer each job key went to is remembered (HospitalityPrintRoute),
 * so a retry stays on that printer and never prints a second copy on the
 * other once it answers again.
 *
 * Server-only.
 */

import { missingForReceipt } from "../model/business-data";
import { channelOf } from "../model/availability";
import { loadStations } from "./stations";
import {
    DIRECT,
    DIRECT_ROUTE,
    stationKindOf,
    stationLabel,
    stationPrepMode,
    stepsOf
} from "../model/stations";
import { noteFor, readNoteTarget } from "../model/check-note";
import { type Prisma } from "@polaris/db";
import { prisma, catalogOwner, inVenueCatalog, venueCatalogOwner } from "./catalog-owner";
import { ownVenue, STANDING, type Actor } from "./audit";
import { hospitalityT, readerLanguage, type HospitalityTranslator } from "./i18n";
import { readDiscount, readModifiers } from "./orders";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { ticketDocumentSchema, ticketToPrint, type PrintBlock } from "@polaris/core/receipt-print";
import { lineTotal } from "../model/pricing";
import { venueLocale } from "../model/money-format";
import { inDrawer, methodLabel, readTenders, readTipPercents, type Tender } from "../model/tenders";
import { allergenList } from "../model/allergens";
import { HospitalityRefusal } from "./outcome";
import { refundTicket } from "../model/refund-ticket";
import type { TicketDocumentInput } from "../model/print-contract";
import type { Codepage, CommandSet, PrinterTransport } from "../model/print-schemas";
import type { PrintDelivery, PrintLine, PrintOrder, SlipWords } from "../model/order-tickets";
import {
    billTicket,
    deliverySlip,
    kitchenTicket,
    receiptTicket,
    shiftTicket,
    testPage,
    xTicket
} from "../model/order-tickets";
import { addressLine, deliveryPayment, mapLink } from "../model/delivery";
import { validZone, venueZone } from "../model/availability";
import type { ShiftReport } from "../model/cash";
import { ticketLabels, ticketWords } from "../model/ticket-words";
import { applyTemplate, readTemplates, type TemplateKind } from "../model/ticket-templates";
import { readLogoRasters } from "../model/logo-raster";
import {
    kickWithReceipt,
    paymentPlan,
    readCashDrawer,
    type ReceiptChoice
} from "../model/cash-drawer";
import { voidTicket } from "../model/void-ticket";
import { movedTicket, type MovedNotice } from "../model/moved-ticket";
import { kitchenPapers } from "../model/kitchen-papers";
import {
    readVirtualPrinters,
    reassigned,
    resolvePrinter,
    storable,
    storedVirtualPrinters,
    withVirtualHeader,
    VIRTUAL_MAX,
    type VirtualPrinter
} from "../model/virtual-printers";

export interface PrinterView {
    readonly id: string;
    readonly name: string;
    readonly transport: PrinterTransport;
    readonly address: string;
    readonly paper: string;
    readonly commandSet: CommandSet;
    readonly codepage: Codepage;
    readonly cutter: boolean;
    /** The device that sends this printer's jobs; null for a network printer. */
    readonly holder: string | null;
    /** What it is plugged into, as that device named it. */
    readonly deviceLabel: string | null;
    readonly problem: string | null;
}

type HostPrinter = Awaited<ReturnType<typeof host.receiptPrinters.listPrinters>>[number];

function printerView(p: HostPrinter): PrinterView {
    return {
        id: p.id,
        name: p.name,
        transport: p.transport,
        address: p.address,
        paper: p.paper,
        commandSet: p.commandSet,
        codepage: p.codepage,
        cutter: p.cutter,
        holder: p.holder,
        deviceLabel: p.deviceLabel,
        problem: p.problem
    };
}

export interface PrinterFields {
    readonly name: string;
    readonly transport: PrinterTransport;
    readonly address: string;
    readonly paper: "58" | "76" | "80";
    readonly commandSet: CommandSet;
    readonly codepage: Codepage;
    readonly cutter: boolean;
    readonly holder: string | null;
    readonly deviceLabel: string | null;
}

export interface VenuePrinting {
    readonly printers: PrinterView[];
    /** The till's printer id, null when none is chosen (or the one chosen is gone). */
    readonly till: string | null;
    /** The printer each station's orders print on ("kitchen", "bar"), only the ones still there. */
    readonly stations: Record<string, string>;
    /** Every station a category or product sends its lines to: kitchen and bar first, then the venue's own names. */
    readonly stationNames: string[];
    /** The name each of those is shown by (the venue's own name for one of its stations). Missing from an older server. */
    readonly stationLabels?: Record<string, string>;
    /** The backup of each printer that has one, only where both are still there. */
    readonly backup: Record<string, string>;
    /** The extra printers each station's order also prints on. Missing from an older server. */
    readonly copies?: Record<string, string[]>;
    /** One paper per printer for every station on it, instead of one per station. Missing from an older server. */
    readonly combine?: boolean;
    /** The virtual printers ("Grill", "Pastry"), each on a printer; every printer stands for itself until changed. Missing from an older server. */
    readonly virtual?: VirtualPrinterView[];
}

export interface VirtualPrinterView {
    readonly id: string;
    readonly name: string;
    readonly printerId: string;
    readonly copies: number;
    /** A printer standing for itself, never saved. */
    readonly derived: boolean;
    /** Its printer reports a problem that keeps the paper from coming out (its backup, if any, takes it). */
    readonly offline: boolean;
    /** Its printer was removed: nothing routed to it prints until it is moved. */
    readonly gone: boolean;
}

type PrinterMap = {
    till?: string | null;
    stations?: Record<string, string>;
    backup?: Record<string, string>;
    copies?: Record<string, string[]>;
    combine?: boolean;
    virtual?: Prisma.InputJsonValue;
};

function printerMap(value: unknown): PrinterMap {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as PrinterMap) : {};
}

function stringRecord(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(
        Object.entries(value).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string"
        )
    );
}

function stationMap(map: PrinterMap): Record<string, string> {
    return stringRecord(map.stations);
}

function backupMap(map: PrinterMap): Record<string, string> {
    return stringRecord(map.backup);
}

/** The extra printers each station's order also prints on (a second copy at the pass, say), read total. */
export function copiesMap(value: unknown): Record<string, string[]> {
    const raw = printerMap(value).copies;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
        Object.entries(raw).flatMap(([station, list]) => {
            const ids = Array.isArray(list)
                ? [...new Set(list.filter((x): x is string => typeof x === "string"))].slice(0, 4)
                : [];
            return ids.length ? [[station, ids]] : [];
        })
    );
}

/** One paper per printer with every station's lines on it (true), or one per station (false, the default). */
export function combinesStations(value: unknown): boolean {
    return printerMap(value).combine === true;
}

/** A problem that keeps the paper from coming out. Low paper still prints. */
export function printerDown(problem: string | null | undefined): boolean {
    return typeof problem === "string" && problem !== "" && problem !== "paper-low";
}

/** Kitchen and bar always (the menu offers them), then every other name in use, once, in alphabetical order. */
export function stationNames(
    used: ReadonlyArray<string | null>,
    venueKeys: readonly string[] = []
): string[] {
    const own = new Set(
        used
            .map((name) => name?.trim() ?? "")
            .filter(
                (name) =>
                    name !== "" &&
                    name !== "kitchen" &&
                    name !== "bar" &&
                    name !== DIRECT_ROUTE &&
                    !venueKeys.includes(name)
            )
    );
    // A venue's own stations in its order; a name only the menu uses after them.
    const listed = venueKeys.length > 0 ? [...venueKeys] : ["kitchen", "bar"];
    return [...listed, ...[...own].sort((a, b) => a.localeCompare(b))];
}

export async function readVenuePrinting(venueId: string): Promise<VenuePrinting> {
    const [printers, venue, categories, products, own, t] = await Promise.all([
        inVenueCatalog(venueId, () => shelfPrinters()),
        prisma.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        }),
        inVenueCatalog(venueId, () => prisma.hospitalityCategory.findMany({ distinct: ["station"], select: { station: true } })),
        inVenueCatalog(venueId, () => prisma.hospitalityProduct.findMany({
            where: { station: { not: null } },
            distinct: ["station"],
            select: { station: true }
        })),
        loadStations(prisma, venueId),
        hospitalityT()
    ]);
    const names = stationNames(
        [...categories, ...products].map((row) => row.station),
        own.map((s) => s.key)
    );
    const map = printerMap(venue.printers);
    const till = map.till ?? null;
    const physical = new Set(printers.map((p) => p.id));
    // A station or a copy may name a virtual printer the venue made, or a printer directly.
    const known = new Set([...physical, ...storedVirtualPrinters(map).map((v) => v.id)]);
    const problems = new Map(printers.map((p) => [p.id, p.problem]));
    return {
        printers: printers.map(printerView),
        till: till && physical.has(till) ? till : null,
        stations: Object.fromEntries(
            Object.entries(stationMap(map)).filter(([, id]) => known.has(id))
        ),
        stationNames: names,
        stationLabels: Object.fromEntries(
            names.map((key) => [key, stationLabel(key, own, (kind) => t(`stations.${kind}`))])
        ),
        backup: Object.fromEntries(
            Object.entries(backupMap(map)).filter(
                ([from, to]) => from !== to && physical.has(from) && physical.has(to)
            )
        ),
        copies: Object.fromEntries(
            Object.entries(copiesMap(map)).map(([station, ids]) => [
                station,
                ids.filter((id) => known.has(id))
            ])
        ),
        combine: combinesStations(map),
        virtual: readVirtualPrinters(map, printers).map((v) => ({
            ...v,
            offline: physical.has(v.printerId) && printerDown(problems.get(v.printerId)),
            gone: !physical.has(v.printerId)
        }))
    };
}

function saveInput(input: PrinterFields) {
    return {
        name: input.name,
        transport: input.transport,
        address: input.address,
        paper: input.paper,
        commandSet: input.commandSet,
        codepage: input.codepage,
        cutter: input.cutter,
        holder: input.holder,
        deviceLabel: input.deviceLabel,
        role: "receipt" as const
    };
}

/** True when the venue has a till printer and that printer still exists; false too when the printer layer cannot be read. */
export async function tillPrinterReady(venueId: string): Promise<boolean> {
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: venueId },
        select: { printers: true }
    });
    const till = venue ? printerMap(venue.printers).till : null;
    if (!till) return false;
    const orgId = await venueCatalogOwner(venueId);
    const printers = await host.receiptPrinters.listPrinters({ orgId }).catch(() => []);
    return printers.some((p) => p.id === till);
}

/** The saved printers this shelf may see and change. */
function shelfPrinters(): Promise<HostPrinter[]> {
    return host.receiptPrinters.listPrinters({ orgId: catalogOwner() });
}

export async function addPrinter(input: PrinterFields): Promise<PrinterView> {
    return printerView(await host.receiptPrinters.savePrinter(saveInput(input), { orgId: catalogOwner() }));
}

/** Changes a saved printer: its name, connection, paper or language. Its till, station and backup choices stay. */
export async function updatePrinter(id: string, input: PrinterFields): Promise<PrinterView> {
    const known = (await shelfPrinters()).some((p) => p.id === id);
    if (!known) throw new HospitalityRefusal("print.printerGone");
    return printerView(await host.receiptPrinters.savePrinter({ id, ...saveInput(input) }, { orgId: catalogOwner() }));
}

/** Network printers answering on the venue's local network, the ones already saved left out. */
export async function discoverPrinters(): Promise<{ address: string; model: string | null }[]> {
    const saved = (await shelfPrinters())
        .filter((p) => p.transport === "lan")
        .map((p) => p.address);
    const found = await host.receiptPrinters.discoverPrinters(saved);
    return found
        .filter((p) => !saved.includes(p.address))
        .map((p) => ({ address: p.address, model: p.model }));
}

/** The due jobs of the printers this device holds, claimed for it to send. */
export function claimDeviceJobs(holder: string) {
    return host.receiptPrinters.claimDeviceJobs(holder);
}

/** What became of a job this device was handed. */
export function settleDeviceJob(
    holder: string,
    jobId: string,
    outcome: Parameters<typeof host.receiptPrinters.settleDeviceJob>[2]
): Promise<boolean> {
    return host.receiptPrinters.settleDeviceJob(holder, jobId, outcome);
}

export async function removePrinter(id: string): Promise<void> {
    if (!(await shelfPrinters()).some((p) => p.id === id)) throw new HospitalityRefusal("print.printerGone");
    await host.receiptPrinters.removePrinter(id, { orgId: catalogOwner() });
}

/** Chooses the till's printer (null: none). Keeps the stations' choices. */
export async function setTillPrinter(venueId: string, printerId: string | null): Promise<void> {
    if (printerId) {
        const known = (await shelfPrinters()).some((p) => p.id === printerId);
        if (!known) throw new HospitalityRefusal("print.printerGone");
    }
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        });
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { printers: { ...printerMap(venue.printers), till: printerId } }
        });
    });
}

/** Chooses the printer a station's orders print on (null: that station prints nothing). Keeps the till's. */
export async function setStationPrinter(
    venueId: string,
    station: string,
    printerId: string | null
): Promise<void> {
    const physical = printerId
        ? (await shelfPrinters()).some((p) => p.id === printerId)
        : true;
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        });
        const map = printerMap(venue.printers);
        // A printer, or a virtual printer the venue made.
        if (!physical && !storedVirtualPrinters(map).some((v) => v.id === printerId))
            throw new HospitalityRefusal("print.printerGone");
        const stations = { ...stationMap(map) };
        if (printerId) stations[station] = printerId;
        else delete stations[station];
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { printers: { ...map, stations } }
        });
    });
}

/** Chooses the printer that takes a printer's papers when it cannot (null: none). Keeps every other choice. */
export async function setBackupPrinter(
    venueId: string,
    printerId: string,
    backupId: string | null
): Promise<void> {
    if (backupId === printerId) throw new HospitalityRefusal("print.backupSelf");
    const known = new Set((await shelfPrinters()).map((p) => p.id));
    if (!known.has(printerId) || (backupId && !known.has(backupId)))
        throw new HospitalityRefusal("print.printerGone");
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        });
        const map = printerMap(venue.printers);
        const backup = { ...backupMap(map) };
        if (backupId) backup[printerId] = backupId;
        else delete backup[printerId];
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { printers: { ...map, backup } }
        });
    });
}

/** `backup`: it came out, on the backup printer, because the usual one could not take it. */
export type PrintOutcome = "printed" | "backup" | "noPrinter" | "busy" | "noDrawer";

/** A paper with the venue's template for its kind applied; the waiter row is found by its printed label. */
function templated(
    venue: { ticketTemplates?: unknown; logoRaster?: unknown },
    kind: TemplateKind,
    document: TicketDocumentInput,
    t: HospitalityTranslator
): TicketDocumentInput {
    const template = readTemplates(venue.ticketTemplates)[kind];
    const applied = applyTemplate(document, template, t("print.order.waiter"));
    const logo = kind === "receipt" && template.logo ? readLogoRasters(venue.logoRaster) : null;
    return logo ? { ...applied, logo } : applied;
}

type Labels = ReturnType<typeof ticketLabels>;

const ROUTE_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_EVERY_MS = 60 * 60 * 1000;
let sweptAt = 0;

/** Forgets routes older than a week, at most once an hour per process. Best-effort. */
async function sweepRoutes(now: number): Promise<void> {
    if (now - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = now;
    await prisma.hospitalityPrintRoute
        .deleteMany({ where: { createdAt: { lt: new Date(now - ROUTE_KEPT_MS) } } })
        .catch(() => undefined);
}

/** Holds a job key for a printer; answers the printer that holds it (an earlier or concurrent request may already have). */
async function claimRoute(jobKey: string, printerId: string): Promise<string> {
    const made = await prisma.hospitalityPrintRoute.createMany({
        data: [{ jobKey, printerId }],
        skipDuplicates: true
    });
    if (made.count === 1) return printerId;
    const held = await prisma.hospitalityPrintRoute.findUnique({
        where: { jobKey },
        select: { printerId: true }
    });
    return held?.printerId ?? printerId;
}

function refusedAs(result: { ok: false; reason: "missing" | "busy" | "no-drawer" }): PrintOutcome {
    if (result.reason === "no-drawer") return "noDrawer";
    return result.reason === "busy" ? "busy" : "noPrinter";
}

/**
 * Queues a paper on its printer, or on that printer's backup when it cannot
 * take it, so one key prints once across the two. Without a backup it is the
 * usual printer's answer, as before.
 */
async function deliver(
    printerId: string,
    backups: Record<string, string>,
    document: TicketDocumentInput,
    labels: Labels,
    key: string,
    queued?: (jobId: string) => void
): Promise<PrintOutcome> {
    void sweepRoutes(Date.now());
    const printers = await host.receiptPrinters.listPrinters();
    const problems = new Map(printers.map((p) => [p.id, p.problem]));
    const wanted = backups[printerId];
    const backup =
        wanted && wanted !== printerId && problems.has(wanted) && !printerDown(problems.get(wanted))
            ? wanted
            : null;
    const first =
        backup && (!problems.has(printerId) || printerDown(problems.get(printerId)))
            ? backup
            : printerId;
    const held = await claimRoute(key, first);
    const result = await host.receiptPrinters.printTicket(held, document, labels, key);
    if (result.ok) {
        queued?.(result.jobId);
        return held === printerId ? "printed" : "backup";
    }
    const other = held === printerId ? backup : held === backup ? printerId : null;
    if (other && !(other === printerId && printerDown(problems.get(printerId)))) {
        // Moves the key only if it still sits where this request put it, so two retries never split it.
        const moved = await prisma.hospitalityPrintRoute.updateMany({
            where: { jobKey: key, printerId: held },
            data: { printerId: other }
        });
        if (moved.count === 1) {
            const second = await host.receiptPrinters.printTicket(other, document, labels, key);
            if (second.ok) {
                queued?.(second.jobId);
                return other === printerId ? "printed" : "backup";
            }
            await prisma.hospitalityPrintRoute.deleteMany({
                where: { jobKey: key, printerId: other }
            });
            return refusedAs(second);
        }
        return refusedAs(result);
    }
    // Nothing queued: the key is free again, so a later try may print anywhere.
    await prisma.hospitalityPrintRoute.deleteMany({ where: { jobKey: key, printerId: held } });
    return refusedAs(result);
}

/**
 * Prints a refund's slip on the till printer. `again` makes a new copy; without
 * it, a second call for the same refund prints nothing more.
 */
export async function printRefund(
    refundId: string,
    actor: Actor,
    again: boolean
): Promise<PrintOutcome> {
    const refund = await prisma.hospitalityRefund.findUnique({
        where: { id: refundId },
        select: {
            kind: true,
            method: true,
            amount: true,
            tip: true,
            reason: true,
            byName: true,
            approvedByName: true,
            confirmation: true,
            createdAt: true,
            lineIds: true,
            order: {
                select: {
                    venueId: true,
                    ticketNo: true,
                    lines: {
                        select: {
                            id: true,
                            name: true,
                            quantity: true,
                            unitPrice: true,
                            taxRateBp: true,
                            modifiers: true,
                            discount: true,
                            status: true,
                            promoOff: true,
                            promoName: true,
                            surcharge: true
                        }
                    }
                }
            }
        }
    });
    if (!refund || refund.kind !== "refund") throw new HospitalityRefusal("print.notFound");
    if (actor.device && actor.venueId !== refund.order.venueId)
        throw new HospitalityRefusal("print.notFound");
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: refund.order.venueId },
        select: {
            name: true,
            businessName: true,
            taxId: true,
            address: true,
            phone: true,
            currency: true,
            footer: true,
            printers: true,
            tenders: true,
            country: true
        }
    });
    const tenders = readTenders(venue.tenders);
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const given = new Set(refund.lineIds);
    const lines = refund.order.lines
        .filter((l) => given.has(l.id))
        .map((l) => ({
            name: l.name,
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            total: lineTotal({
                ...l,
                modifiers: Array.isArray(l.modifiers) ? (l.modifiers as never) : [],
                discount: readDiscount(l.discount)
            })
        }));
    const document = refundTicket({
        venue,
        order: { ticketNo: refund.order.ticketNo },
        refund,
        lines,
        locale,
        drawer: inDrawer(refund.method, tenders),
        words: {
            title: t("print.refund.title"),
            ofTicket: t("print.refund.ofTicket"),
            date: t("print.refund.date"),
            by: t("print.refund.by"),
            approvedBy: t("print.refund.approvedBy"),
            unconfirmed: t("print.refund.unconfirmed"),
            reason: t("print.refund.reason"),
            amountLine: t("print.refund.amountLine"),
            method: methodLabel(refund.method, tenders, t)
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
    return deliver(till, backupMap(printerMap(venue.printers)), document, labels, key);
}

/** The automatic slip after a refund: best-effort, logged, never thrown. */
export async function printRefundQuietly(
    refundId: string,
    actor: Actor
): Promise<PrintOutcome | null> {
    try {
        return await printRefund(refundId, actor, false);
    } catch (caught) {
        console.error(
            "[hospitality] refund slip not printed",
            caught instanceof Error ? caught.message : caught
        );
        return null;
    }
}

export function slipWords(t: HospitalityTranslator, tenders: readonly Tender[] = []): SlipWords {
    return {
        ...ticketWords(t, tenders),
        slipTitle: t("delivery.slip.title"),
        payment: (payment) => t(`delivery.payments.${payment}`),
        paymentLabel: t("delivery.slip.payment"),
        toCollect: t("delivery.slip.collect"),
        changeToCarry: t("delivery.slip.change"),
        paysWith: t("delivery.slip.paysWith"),
        mapScan: t("delivery.slip.map")
    };
}

const VENUE_HEADER = {
    name: true,
    businessName: true,
    taxId: true,
    address: true,
    phone: true,
    logoRaster: true,
    currency: true,
    footer: true,
    printers: true,
    tenders: true,
    tipsEnabled: true,
    tipPercents: true,
    invoiceRequestDays: true,
    country: true,
    ticketTemplates: true,
    cashDrawer: true
} as const;

/** The locale a venue's papers are printed with: the words in the language of whoever pressed Print, the numbers of the venue's country (`venueLocale`), never the region of whoever reprints it. */
export async function ticketLocale(country: string | null | undefined): Promise<string> {
    const language = await readerLanguage();
    return venueLocale(language, country);
}

/** The venue's tip suggestions for the bill: none when it does not take tips. */
function billTips(venue: { tipsEnabled: boolean; tipPercents: number[] }): number[] {
    return venue.tipsEnabled ? readTipPercents(venue.tipPercents) : [];
}

/** A check as the papers print it, with its venue. Another venue's device is answered as if it did not exist. */
async function orderForPrint(orderId: string, actor: Actor) {
    const found = await printableOrder(orderId);
    if (!found || (actor.device && actor.venueId !== found.order.venueId))
        throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, found.order.venueId);
    return found;
}

/** A check as the papers print it, with its venue, whoever asks (the caller decides who may see it). */
export async function printableOrder(orderId: string) {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: {
            venueId: true,
            tableId: true,
            label: true,
            pickupNo: true,
            allergies: true,
            status: true,
            ticketNo: true,
            covers: true,
            waiterName: true,
            note: true,
            noteTarget: true,
            discount: true,
            taxIncluded: true,
            serviceBp: true,
            version: true,
            closedAt: true,
            channel: true,
            areaId: true,
            lines: {
                select: {
                    id: true,
                    name: true,
                    quantity: true,
                    unitPrice: true,
                    taxRateBp: true,
                    modifiers: true,
                    discount: true,
                    note: true,
                    course: true,
                    station: true,
                    status: true,
                    seat: true,
                    remakeOf: true,
                    promoOff: true,
                    promoName: true,
                    surcharge: true,
                    setOf: true,
                    setName: true
                },
                orderBy: { createdAt: "asc" }
            },
            payments: {
                where: STANDING,
                select: { method: true, amount: true, rounding: true, tip: true, tendered: true },
                orderBy: { createdAt: "asc" }
            }
        }
    });
    if (!order) return null;
    const [venue, table] = await Promise.all([
        prisma.hospitalityVenue.findUniqueOrThrow({
            where: { id: order.venueId },
            select: VENUE_HEADER
        }),
        order.tableId
            ? prisma.hospitalityTable.findUnique({
                  where: { id: order.tableId },
                  select: { name: true }
              })
            : null
    ]);
    // A takeaway or delivery sold as a delivery-only brand prints the brand's name.
    const brand =
        !order.tableId && order.areaId
            ? await prisma.hospitalityArea.findFirst({
                  where: { id: order.areaId, brand: true },
                  select: { name: true }
              })
            : null;
    const lines: PrintLine[] = order.lines.map((l) => ({
        ...l,
        modifiers: readModifiers(l.modifiers),
        discount: readDiscount(l.discount)
    }));
    const allergies = allergenList(order.allergies ?? []);
    const named =
        allergies.length > 0
            ? await hospitalityT().then((t) => allergies.map((key) => t(`allergens.${key}`)))
            : [];
    const delivery =
        order.channel === "delivery" ? await printableDelivery(orderId, order.venueId) : null;
    const print: PrintOrder = {
        allergies: named,
        ticketNo: order.ticketNo,
        place: table?.name ?? order.label,
        brand: brand?.name ?? null,
        pickupNo: order.pickupNo,
        channel: channelOf(order),
        covers: order.covers,
        waiterName: order.waiterName,
        note: order.note,
        discount: readDiscount(order.discount),
        taxIncluded: order.taxIncluded,
        serviceBp: order.serviceBp,
        lines,
        payments: order.payments,
        delivery
    };
    return { order, venue, print };
}

/** A delivery as its papers print it, the time it is wanted on the venue's clock in the reader's language. */
async function printableDelivery(orderId: string, venueId: string): Promise<PrintDelivery | null> {
    const [row, venue] = await Promise.all([
        prisma.hospitalityDelivery.findUnique({ where: { orderId } }),
        prisma.hospitalityVenue.findUnique({
            where: { id: venueId },
            select: { timeZone: true, country: true }
        })
    ]);
    if (!row) return null;
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue?.country)]);
    const zone = venueZone(venue ?? {});
    const wanted = row.wantedAt
        ? new Intl.DateTimeFormat(locale, {
              timeStyle: "short",
              timeZone: validZone(zone) ? zone : "UTC"
          }).format(row.wantedAt)
        : t("delivery.asap");
    return {
        name: row.name,
        phone: row.phone,
        address: addressLine(row),
        notes: row.notes,
        wanted,
        mapUrl: mapLink(row),
        payment: deliveryPayment(row.payment),
        changeFor: row.changeFor
    };
}

/**
 * A paper for a routing target: a virtual printer's goes on its printer (or
 * that printer's backup) headed by its name, as many copies as it asks for; a
 * printer routed directly prints as it always did. The key stays the target's,
 * so two virtual printers on one printer are two papers.
 */
function sendVirtual(
    venuePrinters: unknown,
    virtual: readonly VirtualPrinter[],
    target: string,
    document: TicketDocumentInput,
    t: HospitalityTranslator,
    key: string,
    queued?: (jobId: string) => void
): Promise<PrintOutcome> {
    return send(
        venuePrinters,
        resolvePrinter(virtual, target),
        withVirtualHeader(
            document,
            virtual.find((v) => v.id === target)
        ),
        t,
        key,
        queued
    );
}

/** A paper of the venue's, on the printer chosen for it or that printer's backup. */
function send(
    venuePrinters: unknown,
    printerId: string,
    document: TicketDocumentInput,
    t: HospitalityTranslator,
    key: string,
    queued?: (jobId: string) => void
): Promise<PrintOutcome> {
    return deliver(printerId, backupMap(printerMap(venuePrinters)), document, ticketLabels(t), key, queued);
}

/**
 * The receipt of a paid check on the till printer. Printed once per check
 * however often it is asked (the key is the check's id); `again` makes a
 * copy, which never opens the drawer.
 */
export async function printReceipt(
    orderId: string,
    actor: Actor,
    again: boolean,
    kick: boolean = !again
): Promise<PrintOutcome> {
    const { order, venue, print } = await orderForPrint(orderId, actor);
    if (order.status !== "paid") throw new HospitalityRefusal("print.notPaid");
    if (missingForReceipt(venue).length > 0) throw new HospitalityRefusal("till.businessData");
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const template = readTemplates(venue.ticketTemplates).receipt;
    const [t, locale, link] = await Promise.all([
        hospitalityT(),
        ticketLocale(venue.country),
        template.qr ? quietly("receipt link", () => receiptLink(orderId)) : null
    ]);
    const plain = receiptTicket({
        venue,
        order: print,
        locale,
        at: order.closedAt ?? new Date(),
        words: ticketWords(t, readTenders(venue.tenders)),
        kickDrawer: kick && !again,
        drawer: (m) => inDrawer(m, readTenders(venue.tenders))
    });
    const document = templated(venue, "receipt", plain, t);
    // The QR opens the same receipt on the customer's phone; a link that could not be made prints without it.
    // A takeaway's QR is also how the guest hears it is ready (`lib/pickup-push`), so the paper says so.
    // A venue that takes invoice requests online (lib/invoices) says the QR is where to ask.
    const invoices =
        venue.invoiceRequestDays !== 0 && Boolean(venue.taxId?.trim() && venue.address?.trim());
    const scan =
        order.pickupNo !== null
            ? t("receipt.scanPickup")
            : invoices
              ? t("receipt.scanInvoice")
              : t("receipt.scan");
    const scannable = link
        ? {
              ...document,
              qr: link,
              footer: [...(document.footer ?? []), { text: scan, align: "center" as const }]
          }
        : document;
    return send(
        venue.printers,
        till,
        scannable,
        t,
        again ? `receipt:${orderId}:${randomUUID()}` : `receipt:${orderId}`
    );
}

const RECEIPT_TOKEN = /^[A-Za-z0-9_-]{32}$/;

/** The receipt's token of a paid check, made the first time (two tills asking at once share one). */
export async function receiptToken(orderId: string): Promise<string> {
    await prisma.hospitalityOrder.updateMany({
        where: { id: orderId, status: "paid", receiptToken: null },
        data: { receiptToken: randomBytes(24).toString("base64url") }
    });
    const row = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { status: true, receiptToken: true }
    });
    if (!row || row.status !== "paid" || !row.receiptToken)
        throw new HospitalityRefusal("print.notPaid");
    return row.receiptToken;
}

/** The address a customer opens the receipt at: on the Polaris domain, never the till's own address. */
export async function receiptLink(orderId: string): Promise<string> {
    // One after the other: a base that throws must not leave the token's promise rejected with nobody awaiting it.
    const token = await receiptToken(orderId);
    const base = await host.domainService.appBaseUrl();
    return `${base.replace(/\/+$/, "")}/hospitality-link/r/${token}`;
}

/** The receipt link of a check, asked from a till or a handheld of the check's venue. */
export async function receiptLinkFor(orderId: string, actor: Actor): Promise<string> {
    const row = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId },
        select: { venueId: true }
    });
    if (!row || (actor.device && actor.venueId !== row.venueId))
        throw new HospitalityRefusal("orders.gone");
    ownVenue(actor, row.venueId);
    return receiptLink(orderId);
}

/** The receipt behind a link, as its paper reads, in the reader's language; null for a token that names nothing paid. */
export async function readReceipt(token: string): Promise<TicketDocumentInput | null> {
    if (!RECEIPT_TOKEN.test(token)) return null;
    const row = await prisma.hospitalityOrder.findUnique({
        where: { receiptToken: token },
        select: { id: true, status: true }
    });
    if (!row || row.status !== "paid") return null;
    const found = await printableOrder(row.id);
    if (!found) return null;
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(found.venue.country)]);
    return receiptTicket({
        venue: found.venue,
        order: found.print,
        locale,
        at: found.order.closedAt ?? new Date(),
        words: ticketWords(t, readTenders(found.venue.tenders)),
        kickDrawer: false
    });
}

/** What a receipt page draws: the paper's own lines, without what only a printer does. */
export type ReceiptBlock = Extract<PrintBlock, { type: "text" | "row" | "rule" | "feed" }>;

/** The receipt behind a link laid out exactly as it prints, so the page and the paper never disagree. */
export async function readReceiptLayout(token: string): Promise<ReceiptBlock[] | null> {
    const document = await readReceipt(token);
    if (!document) return null;
    const laid = ticketToPrint(
        ticketDocumentSchema.parse(document),
        ticketLabels(await hospitalityT())
    );
    const shown = laid.blocks.filter(
        (b): b is ReceiptBlock =>
            b.type === "text" || b.type === "row" || b.type === "rule" || b.type === "feed"
    );
    while (shown.at(-1)?.type === "feed") shown.pop();
    return shown;
}

/**
 * A finished paper (a full invoice) on a venue's till printer, or that
 * printer's backup. The key decides whether a retry prints again.
 */
export async function printOnTill(
    venueId: string,
    document: TicketDocumentInput,
    key: string
): Promise<PrintOutcome> {
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: venueId },
        select: { printers: true }
    });
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    return send(venue.printers, till, document, await hospitalityT(), key);
}

/**
 * The bill on the till printer. One copy per state of the check (the key
 * carries its version): asking twice for the same bill prints it once, and a
 * bill asked for after another round prints the new total.
 */
export async function printBill(
    orderId: string,
    actor: Actor,
    again: boolean
): Promise<PrintOutcome> {
    const { order, venue, print } = await orderForPrint(orderId, actor);
    if (order.status === "paid" || order.status === "void" || order.status === "walkout")
        throw new HospitalityRefusal("orders.closed");
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const document = templated(
        venue,
        "receipt",
        billTicket({
            venue,
            order: print,
            locale,
            at: new Date(),
            words: ticketWords(t, readTenders(venue.tenders)),
            tips: billTips(venue)
        }),
        t
    );
    return send(
        venue.printers,
        till,
        document,
        t,
        again ? `bill:${orderId}:${randomUUID()}` : `bill:${orderId}:${order.version}`
    );
}

/**
 * The driver's slip on the till printer: the address, the phone, what to
 * collect and the change to carry. Printed whenever asked (a slip lost on the
 * way is printed again), each time a fresh copy.
 */
export async function printDeliverySlip(orderId: string, actor: Actor): Promise<PrintOutcome> {
    const { order, venue, print } = await orderForPrint(orderId, actor);
    if (!print.delivery) throw new HospitalityRefusal("delivery.gone");
    if (order.status === "void") throw new HospitalityRefusal("orders.closed");
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const document = deliverySlip({
        venue,
        order: print,
        locale,
        at: new Date(),
        words: slipWords(t, readTenders(venue.tenders))
    });
    return send(venue.printers, till, document, t, `slip:${orderId}:${randomUUID()}`);
}

/**
 * A closed shift's Z on the till printer. Printed once per shift however often
 * it is asked (the key is the shift); `again` prints a copy, marked as one.
 */
export async function printShift(
    input: {
        venueId: string;
        shiftId: string;
        report: ShiftReport;
        carried: { count: number; due: number };
        shift: Parameters<typeof shiftTicket>[0]["shift"];
    },
    again: boolean
): Promise<PrintOutcome> {
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: input.venueId },
        select: VENUE_HEADER
    });
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const tenders = readTenders(venue.tenders);
    const document = templated(
        venue,
        "report",
        shiftTicket({
            venue,
            locale,
            report: input.report,
            shift: input.shift,
            carried: input.carried,
            copy: again,
            say: (key, values) => t(key as never, values),
            method: (m) => methodLabel(m, tenders, t)
        }),
        t
    );
    return send(
        venue.printers,
        till,
        document,
        t,
        again ? `z:${input.shiftId}:${randomUUID()}` : `z:${input.shiftId}`
    );
}

/**
 * The open shift's X on the till printer. Every press prints (the key is
 * fresh): an X is a snapshot, asked for as often as a manager wants one.
 */
export async function printX(input: {
    venueId: string;
    shiftId: string;
    report: ShiftReport;
    open: { count: number; due: number };
    shift: { openedAt: Date; openedByName: string };
}): Promise<PrintOutcome> {
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: input.venueId },
        select: VENUE_HEADER
    });
    const till = printerMap(venue.printers).till;
    if (!till) return "noPrinter";
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const tenders = readTenders(venue.tenders);
    const document = templated(
        venue,
        "report",
        xTicket({
            venue,
            locale,
            report: input.report,
            shift: input.shift,
            open: input.open,
            at: new Date(),
            say: (key, values) => t(key as never, values),
            method: (m) => methodLabel(m, tenders, t)
        }),
        t
    );
    return send(venue.printers, till, document, t, `x:${input.shiftId}:${randomUUID()}`);
}

/**
 * How one station's order came out. `unset`: the station only prints (no
 * kitchen screen) and has no printer chosen, so nobody there has the order.
 */
export type KitchenOutcome = PrintOutcome | "unset";

/** What a firing printed, per station; empty when no station that got lines has a printer and none only prints. */
export type KitchenPrint = Record<string, KitchenOutcome>;

/**
 * The lines just fired, one order per station on that station's printer. The
 * key is the station and the fired lines, so a retried send prints nothing
 * more. A station with no printer chosen prints nothing: its screen shows the
 * order, or, at a station that only prints, it answers `unset` so the waiter
 * is told the paper never came out. `again` prints a fresh copy (the waiter's
 * "Print again"), only for the stations in `only` when given.
 */
/** What a queued job (lib/print-outbox) adds to a station order. */
export interface KitchenJob {
    /** Its idempotency key: the same job prints a station's paper once. */
    readonly key?: string;
    /** Marks the paper as a copy of one that may already be out. */
    readonly reprint?: boolean;
    /** Told each job the printer layer took. */
    readonly queued?: (jobId: string, stations: readonly string[]) => void;
}

export async function printKitchen(
    orderId: string,
    lineIds: readonly string[],
    actor: Actor,
    again = false,
    only?: readonly string[],
    job: KitchenJob = {}
): Promise<KitchenPrint> {
    if (lineIds.length === 0) return {};
    const { venue, print, order } = await orderForPrint(orderId, actor);
    const stations = stationMap(printerMap(venue.printers));
    const copies = copiesMap(venue.printers);
    const virtual = storedVirtualPrinters(venue.printers);
    const fired = new Set(lineIds);
    const byStation = new Map<string, PrintLine[]>();
    for (const line of print.lines) {
        // A line served by whoever took it has no station and no paper.
        if (
            !fired.has(line.id) ||
            line.status === "void" ||
            line.station === DIRECT ||
            (only && !only.includes(line.station))
        )
            continue;
        byStation.set(line.station, [...(byStation.get(line.station) ?? []), line]);
    }
    const outcomes: KitchenPrint = {};
    if (byStation.size === 0) return outcomes;
    const [own, steps] = await Promise.all([
        loadStations(prisma, order.venueId),
        prisma.hospitalityVenue.findUnique({
            where: { id: order.venueId },
            select: { prepStep: true, prepMode: true }
        })
    ]);
    const printOnly = (station: string) =>
        stationPrepMode(station, own, stepsOf(steps).prepMode) === "print";
    for (const station of byStation.keys())
        if (!stations[station] && printOnly(station)) outcomes[station] = "unset";
    if (![...byStation.keys()].some((station) => stations[station])) return outcomes;
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const words = ticketWords(t, readTenders(venue.tenders));
    const label = (station: string) => stationLabel(station, own, (kind) => t(`stations.${kind}`));
    for (const paper of kitchenPapers(
        [...byStation.keys()],
        stations,
        copies,
        combinesStations(venue.printers)
    )) {
        const lines = paper.stations.flatMap((station) => byStation.get(station) ?? []);
        // A note for the bar stays off the kitchen's paper, and the other way round.
        const note = noteFor(
            print.note,
            readNoteTarget(order.noteTarget),
            paper.stations.map((station) => stationKindOf(station, own))
        );
        const document = templated(
            venue,
            "kitchen",
            kitchenTicket({
                stationName:
                    paper.stations.map(label).join(" + ") +
                    (job.reprint ? ` - ${t("print.reprintMark")}` : ""),
                order: { ...print, note },
                lines,
                locale,
                at: new Date(),
                words
            }),
            t
        );
        const ids = lines
            .map((l) => l.id)
            .sort()
            .join(",");
        // A station's own printer keeps the key it always had, so a paper queued before an update never prints twice.
        const alone =
            paper.stations.length === 1 && stations[paper.stations[0]!] === paper.printerId;
        const scope = alone ? paper.stations[0] : `${paper.stations.join("+")}@${paper.printerId}`;
        // A queued job names its own paper, so a line voided between two tries never prints the rest twice.
        const key = job.key
            ? `kitchen:${scope}:${job.key}`
            : `kitchen:${scope}:${createHash("sha256").update(ids).digest("hex").slice(0, 40)}${again ? `:${randomUUID()}` : ""}`;
        const outcome = await sendVirtual(
            venue.printers,
            virtual,
            paper.printerId,
            document,
            t,
            key,
            job.queued && ((jobId) => job.queued!(jobId, paper.stations))
        );
        // A station reads as printed only when every paper it is on came out.
        for (const station of paper.stations) outcomes[station] = worse(outcomes[station], outcome);
    }
    return outcomes;
}

const OUTCOME_RANK: Readonly<Record<KitchenOutcome, number>> = {
    printed: 0,
    backup: 1,
    busy: 2,
    noDrawer: 2,
    noPrinter: 3,
    unset: 3
};

/** Of two papers' outcomes, the one the waiter must hear about. */
export function worse(before: KitchenOutcome | undefined, now: KitchenOutcome): KitchenOutcome {
    return before === undefined || OUTCOME_RANK[now] > OUTCOME_RANK[before] ? now : before;
}

/** The automatic papers (a receipt on paying, an order on firing): best-effort, logged, never thrown. */
export async function quietly<T>(what: string, print: () => Promise<T>): Promise<T | null> {
    try {
        return await print();
    } catch (caught) {
        console.error(
            `[hospitality] ${what} not printed`,
            caught instanceof Error ? caught.message : caught
        );
        return null;
    }
}

/**
 * Opens the cash drawer wired to the till printer, printing nothing. One kick
 * per key: a retried request (the same no sale, the same cash move) never
 * opens it twice. "noPrinter" when the venue has no till printer, which is
 * also a venue with no drawer to open.
 */
export async function kickDrawer(venueId: string, key: string): Promise<PrintOutcome> {
    const venue = await prisma.hospitalityVenue.findUniqueOrThrow({
        where: { id: venueId },
        select: { printers: true, cashDrawer: true }
    });
    const drawer = readCashDrawer(venue.cashDrawer);
    // Opened with its key, or by a cash machine: nothing here can pulse it.
    if (drawer.mode === "manual" || drawer.mode === "external") return "noDrawer";
    const target = drawer.printerId ?? printerMap(venue.printers).till;
    if (!target) return "noPrinter";
    const result = await host.receiptPrinters.openDrawer(target, key);
    return result.ok ? "printed" : refusedAs(result);
}

/** What paying a check printed and opened, as the venue's drawer settings say (model/cash-drawer). */
export interface PaidPapers {
    /** The receipt, when it printed on paying; null when it was not to print then (or failed quietly). */
    readonly printed: PrintOutcome | null;
    readonly receipt: ReceiptChoice;
    /** Offer a full invoice now. */
    readonly invoice: boolean;
    /** The drawer's own pulse, when the receipt did not carry it (another printer, no receipt). */
    readonly drawer: PrintOutcome | null;
    /** The drawer opens with its key: the screen says so. */
    readonly byHand: boolean;
}

/**
 * The papers of a check just paid: the receipt when the venue prints it on
 * paying, and the drawer opened when a method that opens it was used - on the
 * receipt's own pulse when it prints on the drawer's printer, else on a pulse
 * of its own. Each keyed by the check, so a retried payment never prints or
 * opens twice. Best-effort: never thrown.
 */
export async function paidPapers(orderId: string, actor: Actor): Promise<PaidPapers> {
    const { venue, print, order } = await orderForPrint(orderId, actor);
    const tenders = readTenders(venue.tenders);
    const change = print.payments.reduce(
        (sum, p) => sum + Math.max(0, (p.tendered ?? 0) - p.amount - p.tip),
        0
    );
    const methods = print.payments.filter((p) => p.amount > 0 || p.tip > 0).map((p) => p.method);
    const plan = paymentPlan(readCashDrawer(venue.cashDrawer), methods, change > 0, (m) =>
        inDrawer(m, tenders)
    );
    const withReceipt = kickWithReceipt(plan, printerMap(venue.printers).till ?? null);
    const printed =
        plan.receipt === "always"
            ? await quietly("receipt", () => printReceipt(orderId, actor, false, withReceipt))
            : null;
    const drawer =
        plan.kick && !withReceipt
            ? await quietly("drawer", () => kickDrawer(order.venueId, `pay:${orderId}`))
            : null;
    return { printed, receipt: plan.receipt, invoice: plan.invoice, drawer, byHand: plan.byHand };
}

/**
 * The VOID paper at each station that had a printed order for lines now taken
 * off: one per station printer (and its copies), keyed by the removal so a
 * retried one never prints two. A station with only a screen drops the line
 * there and gets no paper. Best-effort.
 */
export async function printVoid(
    input: {
        orderId: string;
        lines: readonly PrintLine[];
        reason: string;
        by: string;
        key: string;
    },
    actor: Actor,
    only?: readonly string[],
    job: KitchenJob = {}
): Promise<KitchenPrint> {
    const sent = input.lines.filter((l) => l.station !== DIRECT && l.status !== "pending");
    if (sent.length === 0) return {};
    const { venue, print, order } = await orderForPrint(input.orderId, actor);
    const stations = stationMap(printerMap(venue.printers));
    const byStation = new Map<string, PrintLine[]>();
    for (const line of sent)
        if (stations[line.station] && (!only || only.includes(line.station)))
            byStation.set(line.station, [...(byStation.get(line.station) ?? []), line]);
    if (byStation.size === 0) return {};
    const [t, locale, own] = await Promise.all([
        hospitalityT(),
        ticketLocale(venue.country),
        loadStations(prisma, order.venueId)
    ]);
    const words = ticketWords(t, readTenders(venue.tenders));
    const template = readTemplates(venue.ticketTemplates).void;
    const virtual = storedVirtualPrinters(venue.printers);
    const outcomes: KitchenPrint = {};
    for (const paper of kitchenPapers(
        [...byStation.keys()],
        stations,
        copiesMap(venue.printers),
        combinesStations(venue.printers)
    )) {
        const lines = paper.stations.flatMap((station) => byStation.get(station) ?? []);
        const stationName =
            paper.stations
                .map((station) => stationLabel(station, own, (kind) => t(`stations.${kind}`)))
                .join(" + ") + (job.reprint ? ` - ${t("print.reprintMark")}` : "");
        const document = applyTemplate(
            voidTicket({
                stationName,
                order: print,
                lines,
                reason: input.reason,
                by: input.by,
                locale,
                at: new Date(),
                words: {
                    date: words.date,
                    course: words.course,
                    without: words.without,
                    title: t("voids.ticketTitle"),
                    reason: t("voids.reason"),
                    by: t("voids.by")
                }
            }),
            template
        );
        const outcome = await sendVirtual(
            venue.printers,
            virtual,
            paper.printerId,
            document,
            t,
            // Two stations on one printer are two papers: each has its own key.
            `void:${input.key}:${paper.stations.join("+")}:${paper.printerId}`,
            job.queued && ((jobId) => job.queued!(jobId, paper.stations))
        );
        for (const station of paper.stations) outcomes[station] = worse(outcomes[station], outcome);
    }
    return outcomes;
}

/** The notice to each station that already has a ticket of a check now at another table. */
export async function printMoved(
    orderId: string,
    notice: MovedNotice,
    actor: Actor,
    only?: readonly string[],
    job: KitchenJob = {}
): Promise<KitchenPrint> {
    const { venue, print, order } = await orderForPrint(orderId, actor);
    const stations = stationMap(printerMap(venue.printers));
    const byStation = new Map<string, MovedNotice["lines"][number][]>();
    for (const line of notice.lines)
        if (!only || only.includes(line.station))
            byStation.set(line.station, [...(byStation.get(line.station) ?? []), line]);
    const [own, steps] = await Promise.all([
        loadStations(prisma, order.venueId),
        prisma.hospitalityVenue.findUnique({
            where: { id: order.venueId },
            select: { prepStep: true, prepMode: true }
        })
    ]);
    const outcomes: KitchenPrint = {};
    for (const station of byStation.keys())
        if (!stations[station] && stationPrepMode(station, own, stepsOf(steps).prepMode) === "print")
            outcomes[station] = "unset";
    const printed = [...byStation.keys()].filter((station) => stations[station]);
    if (printed.length === 0) return outcomes;
    const [t, locale] = await Promise.all([hospitalityT(), ticketLocale(venue.country)]);
    const words = ticketWords(t, readTenders(venue.tenders));
    const virtual = storedVirtualPrinters(venue.printers);
    for (const paper of kitchenPapers(
        printed,
        stations,
        copiesMap(venue.printers),
        combinesStations(venue.printers)
    )) {
        const document = applyTemplate(
            movedTicket({
                stationName:
                    paper.stations
                        .map((station) => stationLabel(station, own, (kind) => t(`stations.${kind}`)))
                        .join(" + ") + (job.reprint ? ` - ${t("print.reprintMark")}` : ""),
                title: t("print.moved"),
                from: notice.from,
                to: notice.to,
                by: actor.name || print.waiterName,
                lines: paper.stations.flatMap((station) => byStation.get(station) ?? []),
                locale,
                at: new Date(),
                words: { date: words.date, by: t("voids.by") }
            }),
            readTemplates(venue.ticketTemplates).kitchen
        );
        const outcome = await sendVirtual(
            venue.printers,
            virtual,
            paper.printerId,
            document,
            t,
            `moved:${paper.stations.join("+")}:${paper.printerId}:${job.key ?? randomUUID()}`,
            job.queued && ((jobId) => job.queued!(jobId, paper.stations))
        );
        for (const station of paper.stations) outcomes[station] = worse(outcomes[station], outcome);
    }
    return outcomes;
}

/** A test page on one printer, naming it, so the one on the counter is sure to be the one chosen. */
export async function printTestPage(printerId: string): Promise<PrintOutcome> {
    const printer = (await shelfPrinters()).find((p) => p.id === printerId);
    if (!printer) throw new HospitalityRefusal("print.printerGone");
    const t = await hospitalityT();
    const document = await testDocument(printer, t);
    // The page names this printer: it never goes to a backup.
    const result = await host.receiptPrinters.printTicket(
        printerId,
        document,
        ticketLabels(t),
        `test:${randomUUID()}`
    );
    return result.ok ? "printed" : refusedAs(result);
}

async function testDocument(
    printer: HostPrinter,
    t: HospitalityTranslator
): Promise<TicketDocumentInput> {
    const locale = await readerLanguage();
    return testPage({
        printer: {
            name: printer.name,
            paper: printer.paper,
            address:
                !printer.transport || printer.transport === "lan"
                    ? printer.address
                    : (printer.deviceLabel ?? t(`print.transports.${printer.transport}`))
        },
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
}

/**
 * A test page for a virtual printer: headed by its name, as many copies as it
 * prints, on its printer or that printer's backup, the way its orders go.
 */
export async function printVirtualTestPage(
    venueId: string,
    virtualId: string
): Promise<PrintOutcome> {
    const [printers, venue] = await Promise.all([
        shelfPrinters(),
        prisma.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        })
    ]);
    const entry = readVirtualPrinters(venue.printers, printers).find((v) => v.id === virtualId);
    if (!entry) throw new HospitalityRefusal("print.virtual.gone");
    const printer = printers.find((p) => p.id === entry.printerId);
    if (!printer) throw new HospitalityRefusal("print.printerGone");
    const t = await hospitalityT();
    const document = withVirtualHeader(await testDocument(printer, t), entry);
    return send(venue.printers, printer.id, document, t, `test:${randomUUID()}`);
}

/**
 * Makes or changes a virtual printer: its name, the printer it prints on and
 * its copies. A printer standing for itself (same id, never saved) is saved
 * the first time it is changed. Returns its id.
 */
export async function saveVirtualPrinter(
    venueId: string,
    input: { id?: string; name: string; printerId: string; copies: number }
): Promise<string> {
    const physical = new Set((await shelfPrinters()).map((p) => p.id));
    if (!physical.has(input.printerId)) throw new HospitalityRefusal("print.printerGone");
    return prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        });
        const map = printerMap(venue.printers);
        const stored = storedVirtualPrinters(map);
        const id = input.id ?? randomUUID();
        const at = stored.findIndex((v) => v.id === id);
        if (input.id && at < 0 && !physical.has(input.id))
            throw new HospitalityRefusal("print.virtual.gone");
        if (at < 0 && stored.length >= VIRTUAL_MAX)
            throw new HospitalityRefusal("print.virtual.tooMany", { max: VIRTUAL_MAX });
        const entry: VirtualPrinter = {
            id,
            name: input.name,
            printerId: input.printerId,
            copies: input.copies,
            derived: false
        };
        const next = at < 0 ? [...stored, entry] : stored.map((v, i) => (i === at ? entry : v));
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { printers: { ...map, virtual: storable(next) } }
        });
        return id;
    });
}

/**
 * Removes a virtual printer. One the venue made stops being a target: the
 * stations on it print nowhere and copies naming it go. One saved over a
 * printer of the same id goes back to standing for that printer.
 */
export async function removeVirtualPrinter(venueId: string, id: string): Promise<void> {
    const physical = (await shelfPrinters()).some((p) => p.id === id);
    await prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        });
        const map = printerMap(venue.printers);
        const virtual = storable(storedVirtualPrinters(map).filter((v) => v.id !== id));
        if (physical) {
            await tx.hospitalityVenue.update({
                where: { id: venueId },
                data: { printers: { ...map, virtual } }
            });
            return;
        }
        const stations = Object.fromEntries(
            Object.entries(stationMap(map)).filter(([, target]) => target !== id)
        );
        const copies = Object.fromEntries(
            Object.entries(copiesMap(map)).flatMap(([station, ids]) => {
                const kept = ids.filter((target) => target !== id);
                return kept.length ? [[station, kept]] : [];
            })
        );
        await tx.hospitalityVenue.update({
            where: { id: venueId },
            data: { printers: { ...map, virtual, stations, copies } }
        });
    });
}

/**
 * Moves everything printing on `from` onto `to` in one step, for a printer
 * that broke: its virtual printers, and the stations and copies routed to it
 * directly. The till and the backups stay as they are. Returns how many
 * moved.
 */
export async function reassignPrinter(
    venueId: string,
    from: string,
    to: string
): Promise<{ moved: number }> {
    if (from === to) throw new HospitalityRefusal("print.virtual.reassignSelf");
    const printers = await shelfPrinters();
    if (!printers.some((p) => p.id === to)) throw new HospitalityRefusal("print.printerGone");
    const fromName = printers.find((p) => p.id === from)?.name ?? null;
    return prisma.$transaction(async (tx) => {
        const venue = await tx.hospitalityVenue.findUniqueOrThrow({
            where: { id: venueId },
            select: { printers: true }
        });
        const map = printerMap(venue.printers);
        const referenced =
            Object.values(stationMap(map)).includes(from) ||
            Object.values(copiesMap(map)).some((ids) => ids.includes(from));
        const result = reassigned(map, from, to, fromName, referenced);
        if (result.moved > 0)
            await tx.hospitalityVenue.update({
                where: { id: venueId },
                data: { printers: { ...map, virtual: storable(result.virtual) } }
            });
        return { moved: result.moved };
    });
}

/**
 * A part of a check paid (one guest of a split bill): the drawer opens for it
 * as for a whole check, with no receipt yet (that prints when the check
 * closes). Keyed by the payment, so a retried part never opens it twice.
 */
export async function partPaidDrawer(
    orderId: string,
    actor: Actor,
    payments: ReadonlyArray<{
        id: string;
        method: string;
        amount: number;
        tip: number;
        tendered: number;
    }>
): Promise<{ drawer: PrintOutcome | null; byHand: boolean }> {
    const { venue, order } = await orderForPrint(orderId, actor);
    const tenders = readTenders(venue.tenders);
    const change = payments.some((p) => p.tendered > p.amount + p.tip);
    const plan = paymentPlan(
        readCashDrawer(venue.cashDrawer),
        payments.map((p) => p.method),
        change,
        (m) => inDrawer(m, tenders)
    );
    if (!plan.kick) return { drawer: null, byHand: plan.byHand };
    const key = `pay:${orderId}:${payments
        .map((p) => p.id)
        .sort()
        .join(",")}`;
    return { drawer: await quietly("drawer", () => kickDrawer(order.venueId, key)), byHand: false };
}

/** Moved to model/ticket-words so the template preview draws with the same words; kept here for every importer. */
export { ticketLabels, ticketWords };
