/**
 * The ticket printers an app may print to, and the one call that prints.
 *
 * Apps (Hospitality) reach this through the app host: they list the printers,
 * add one, and hand a `TicketDocument` to `printTicket`, which lays it out for
 * that printer's paper, code page and command set and queues the result
 * (print-queue.ts). The document is validated here, so what an app passes can
 * never become a printer command; a network printer's address is checked here,
 * so a printer row can only ever point at the local network.
 *
 * A printer is reached one of two ways. A network printer ("lan") is sent its
 * jobs by this server. Every other one - USB, serial, Bluetooth, the print
 * dialog, a printer installed on a computer with the desktop app - is plugged
 * into a till device, which collects its jobs from the same queue and sends
 * them itself (device-jobs.ts); `holder` is the id that device keeps.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as queue from "./print-queue";
import * as print from "@polaris/core/receipt-print";

export const TRANSPORTS = ["lan", "usb", "serial", "bluetooth", "system", "desktop"] as const;

export type Transport = (typeof TRANSPORTS)[number];

/** A device sending a printer's jobs checks in at least this often while it is on; longer and the printer counts as unreachable. */
export const HOLDER_SILENT_MS = 90_000;

export interface PrinterView {
    readonly id: string;
    readonly name: string;
    readonly transport: Transport;
    readonly address: string;
    readonly port: number;
    readonly paper: print.PaperWidth;
    readonly commandSet: print.CommandSet;
    readonly codepage: print.Codepage;
    readonly cutter: boolean;
    /** The device that sends this printer's jobs; null for a network printer. */
    readonly holder: string | null;
    /** What the printer is plugged into, as that device named it ("USB 0416:5011", "Bluetooth MPT-II"). */
    readonly deviceLabel: string | null;
    readonly role: string;
    /** Last problem the printer reported, null when it was ready. */
    readonly problem: string | null;
}

const holderId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const printerInput = z
    .object({
        id: z.string().uuid().optional(),
        name: z.string().trim().min(1).max(60),
        transport: z.enum(TRANSPORTS).default("lan"),
        address: z.string().trim().max(15).default(""),
        port: z.number().int().refine(print.isPrinterPort, "port").default(print.DEFAULT_RAW_PORT),
        paper: z.enum(print.PAPER_WIDTHS).default("80"),
        commandSet: z.enum(print.COMMAND_SETS).default("escpos"),
        codepage: z.enum(["cp858", "cp1252", "cp850", "cp437"]).default("cp858"),
        cutter: z.boolean().default(true),
        holder: holderId.nullable().default(null),
        deviceLabel: z.string().trim().max(120).nullable().default(null),
        role: z.enum(["receipt", "kitchen", "bar"]).default("receipt")
    })
    .superRefine((input, context) => {
        if (input.transport === "lan") {
            if (!print.isPrinterAddress(input.address)) context.addIssue({ code: "custom", path: ["address"], message: "address" });
            // The server prints over the network in a command language; a page needs a driver on a device.
            if (input.commandSet === "page") context.addIssue({ code: "custom", path: ["commandSet"], message: "commandSet" });
            return;
        }
        if (!input.holder) context.addIssue({ code: "custom", path: ["holder"], message: "holder" });
        // The print dialog takes a page, never command bytes.
        if (input.transport === "system" && input.commandSet !== "page") context.addIssue({ code: "custom", path: ["commandSet"], message: "commandSet" });
        // A page needs a driver: only the print dialog and the desktop app's installed printers have one.
        if (input.commandSet === "page" && input.transport !== "system" && input.transport !== "desktop") context.addIssue({ code: "custom", path: ["commandSet"], message: "commandSet" });
    });
export type PrinterInput = z.input<typeof printerInput>;

const VIEW = {
    id: true,
    name: true,
    transport: true,
    address: true,
    port: true,
    paper: true,
    commandSet: true,
    codepage: true,
    cutter: true,
    holder: true,
    deviceLabel: true,
    role: true,
    problem: true,
    checkedAt: true
} as const;

type Row = {
    id: string;
    name: string;
    transport: string;
    address: string;
    port: number;
    paper: string;
    commandSet: string;
    codepage: string;
    cutter: boolean;
    holder: string | null;
    deviceLabel: string | null;
    role: string;
    problem: string | null;
    checkedAt: Date | null;
};

function oneOf<T extends string>(values: readonly T[], value: string, fallback: T): T {
    return (values as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * A printer as apps see it. A device printer whose device has not checked in
 * lately is unreachable, whatever it last said: its till is off or the page is
 * closed, so a paper for it should go to the backup.
 */
export function view(row: Row, now = Date.now()): PrinterView {
    const transport = oneOf(TRANSPORTS, row.transport, "lan");
    const silent = transport !== "lan" && (!row.checkedAt || now - row.checkedAt.getTime() > HOLDER_SILENT_MS);
    return {
        id: row.id,
        name: row.name,
        transport,
        address: row.address,
        port: row.port,
        paper: oneOf(print.PAPER_WIDTHS, row.paper, "80"),
        commandSet: oneOf(print.COMMAND_SETS, row.commandSet, "escpos"),
        codepage: oneOf(print.CODEPAGES, row.codepage, "cp858"),
        cutter: row.cutter,
        holder: row.holder,
        deviceLabel: row.deviceLabel,
        role: row.role,
        problem: row.problem ?? (silent ? "unreachable" : null)
    };
}

/** Whose printers: an organization's, or null for the venues with none. Left out of a call, every printer. */
export interface PrinterOwner {
    readonly orgId: string | null;
}

export async function listPrinters(owner?: PrinterOwner): Promise<PrinterView[]> {
    const rows = await prisma.receiptPrinter.findMany({ where: owner && { orgId: owner.orgId }, select: VIEW, orderBy: { createdAt: "asc" }, take: 100 });
    return rows.map((row) => view(row));
}

/** Adds a printer, or changes one when `id` names it. Throws a ZodError on a bad address, port or combination. */
export async function savePrinter(raw: PrinterInput, owner?: PrinterOwner): Promise<PrinterView> {
    const input = printerInput.parse(raw);
    const lan = input.transport === "lan";
    const data = {
        name: input.name,
        transport: input.transport,
        address: lan ? input.address : "",
        port: input.port,
        paper: input.paper,
        commandSet: input.commandSet,
        codepage: input.codepage,
        cutter: input.cutter,
        holder: lan ? null : input.holder,
        deviceLabel: lan ? null : input.deviceLabel,
        role: input.role,
        // A changed connection is a new start: the old problem belonged to the old one.
        problem: null,
        // A device printer counts as reachable from the moment its device saved it.
        checkedAt: lan ? null : new Date()
    };
    const row = input.id
        ? await prisma.receiptPrinter.update({ where: { id: input.id, ...owner }, data, select: VIEW })
        : await prisma.receiptPrinter.create({ data: { ...data, ...owner }, select: VIEW });
    return view(row);
}

/** Removes a printer and its queued jobs. Removing one already gone is not an error. */
export async function removePrinter(id: string, owner?: PrinterOwner): Promise<void> {
    await prisma.receiptPrinter.deleteMany({ where: { id, ...owner } });
}

export type PrintTicketResult =
    | { readonly ok: true; readonly jobId: string; readonly created: boolean }
    | { readonly ok: false; readonly reason: "missing" | "busy" | "no-drawer" };

/** A printer's settings as the encoder takes them; null when the printer is gone. */
async function profileOf(printerId: string): Promise<print.PrinterProfile | null> {
    const printer = await prisma.receiptPrinter.findUnique({
        where: { id: printerId },
        select: { paper: true, columns: true, codepage: true, codepageNumber: true, impact: true, commandSet: true, cutter: true }
    });
    if (!printer) return null;
    return print.printerProfileSchema.parse({
        paper: printer.paper,
        codepage: printer.codepage,
        ...(printer.columns === null || printer.columns === undefined ? {} : { columns: printer.columns }),
        ...(printer.codepageNumber === null || printer.codepageNumber === undefined ? {} : { codepageNumber: printer.codepageNumber }),
        impact: printer.impact,
        commandSet: oneOf(print.COMMAND_SETS, printer.commandSet ?? "escpos", "escpos"),
        cutter: printer.cutter ?? true
    });
}

/** Queues bytes for a printer under the caller's key; a full queue is answered, not thrown. */
async function queueBytes(printerId: string, key: string, bytes: Uint8Array): Promise<PrintTicketResult> {
    try {
        const job = await queue.enqueue(printerId, key, bytes);
        return { ok: true, jobId: job.id, created: job.created };
    } catch (caught) {
        if (caught instanceof queue.QueueFullError) return { ok: false, reason: "busy" };
        throw caught;
    }
}

/**
 * Lays a ticket out for the printer and queues it. `jobKey` is the caller's
 * idempotency key: the same key for the same printer prints once. Throws a
 * ZodError when the document breaks the contract.
 */
export async function printTicket(printerId: string, document: print.TicketDocumentInput, labels: print.TicketLabels, jobKey: string): Promise<PrintTicketResult> {
    const ticket = print.ticketDocumentSchema.parse(document);
    const key = z.string().min(1).max(200).parse(jobKey);
    const profile = await profileOf(printerId);
    if (!profile) return { ok: false, reason: "missing" };
    const raster = ticket.logo?.[profile.paper];
    const logo = raster ? { type: "image" as const, ...raster, align: "center" as const } : null;
    return queueBytes(printerId, key, print.encodeFor(print.ticketToPrint(ticket, labels, logo), profile));
}

/**
 * Where queued jobs are, for a caller that must know the paper came out. A job
 * missing from the answer is gone (its printer was removed).
 */
export async function jobStates(ids: readonly string[]): Promise<{ id: string; state: string; problem: string | null }[]> {
    const wanted = z.array(z.string().uuid()).max(500).parse(ids);
    return prisma.receiptPrintJob.findMany({ where: { id: { in: wanted } }, select: { id: true, state: true, problem: true } });
}

/**
 * Opens the cash drawer wired to a printer (`ESC p`, or Star's `BEL`) and
 * prints nothing: a "no sale", or cash put in or taken out. Queued like a
 * ticket, under the caller's key, so a retried request opens it once. A
 * printer reached through its driver has no way to pulse a drawer, and says so.
 */
export async function openDrawer(printerId: string, jobKey: string): Promise<PrintTicketResult> {
    const key = z.string().min(1).max(200).parse(jobKey);
    const profile = await profileOf(printerId);
    if (!profile) return { ok: false, reason: "missing" };
    if (print.commandSetOf(profile) === "page") return { ok: false, reason: "no-drawer" };
    return queueBytes(printerId, key, print.encodeFor({ blocks: [{ type: "drawer" }] }, profile));
}
