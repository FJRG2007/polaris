/**
 * The ticket printers an app may print to, and the one call that prints.
 *
 * Apps (Hospitality) reach this through the app host: they list the printers,
 * add one by its address on the local network, and hand a `TicketDocument` to
 * `printTicket`, which lays it out for that printer's paper and code page and
 * queues the bytes (print-queue.ts). The document is validated here, so what an
 * app passes can never become a printer command; the address is checked here,
 * so a printer row can only ever point at the local network.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as queue from "./print-queue";
import * as print from "@polaris/core/receipt-print";

export interface PrinterView {
    readonly id: string;
    readonly name: string;
    readonly address: string;
    readonly port: number;
    readonly paper: print.PaperWidth;
    readonly role: string;
    /** Last problem the printer reported, null when it was ready. */
    readonly problem: string | null;
}

export const printerInput = z.object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(60),
    address: z.string().trim().refine(print.isPrinterAddress, "address"),
    port: z.number().int().refine(print.isPrinterPort, "port").default(print.DEFAULT_RAW_PORT),
    paper: z.enum(print.PAPER_WIDTHS).default("80"),
    role: z.enum(["receipt", "kitchen", "bar"]).default("receipt")
});
export type PrinterInput = z.input<typeof printerInput>;

const VIEW = { id: true, name: true, address: true, port: true, paper: true, role: true, problem: true } as const;

function view(row: { id: string; name: string; address: string; port: number; paper: string; role: string; problem: string | null }): PrinterView {
    const paper = (print.PAPER_WIDTHS as readonly string[]).includes(row.paper) ? (row.paper as print.PaperWidth) : "80";
    return { ...row, paper };
}

export async function listPrinters(): Promise<PrinterView[]> {
    const rows = await prisma.receiptPrinter.findMany({ select: VIEW, orderBy: { createdAt: "asc" }, take: 100 });
    return rows.map(view);
}

/** Adds a printer, or changes one when `id` names it. Throws a ZodError on a bad address or port. */
export async function savePrinter(raw: PrinterInput): Promise<PrinterView> {
    const input = printerInput.parse(raw);
    const data = { name: input.name, address: input.address, port: input.port, paper: input.paper, role: input.role, transport: "lan" };
    const row = input.id
        ? await prisma.receiptPrinter.update({ where: { id: input.id }, data, select: VIEW })
        : await prisma.receiptPrinter.create({ data, select: VIEW });
    return view(row);
}

/** Removes a printer and its queued jobs. Removing one already gone is not an error. */
export async function removePrinter(id: string): Promise<void> {
    await prisma.receiptPrinter.deleteMany({ where: { id } });
}

export type PrintTicketResult =
    | { readonly ok: true; readonly jobId: string; readonly created: boolean }
    | { readonly ok: false; readonly reason: "missing" | "busy" };

/** A printer's paper settings as the encoder takes them; null when the printer is gone. */
async function profileOf(printerId: string): Promise<print.PrinterProfile | null> {
    const printer = await prisma.receiptPrinter.findUnique({
        where: { id: printerId },
        select: { paper: true, columns: true, codepage: true, codepageNumber: true, impact: true }
    });
    if (!printer) return null;
    return print.printerProfileSchema.parse({
        paper: printer.paper,
        codepage: printer.codepage,
        ...(printer.columns === null ? {} : { columns: printer.columns }),
        ...(printer.codepageNumber === null ? {} : { codepageNumber: printer.codepageNumber }),
        impact: printer.impact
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
    return queueBytes(printerId, key, print.encodeEscPos(print.ticketToPrint(ticket, labels), profile));
}

/**
 * Opens the cash drawer wired to a printer (`ESC p`) and prints nothing: a
 * "no sale", or cash put in or taken out. Queued like a ticket, under the
 * caller's key, so a retried request opens it once.
 */
export async function openDrawer(printerId: string, jobKey: string): Promise<PrintTicketResult> {
    const key = z.string().min(1).max(200).parse(jobKey);
    const profile = await profileOf(printerId);
    if (!profile) return { ok: false, reason: "missing" };
    return queueBytes(printerId, key, print.encodeEscPos({ blocks: [{ type: "drawer" }] }, profile));
}
