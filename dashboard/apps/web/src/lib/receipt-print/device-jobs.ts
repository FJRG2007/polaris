/**
 * Print jobs for printers a till device sends itself (USB, serial, Bluetooth,
 * the print dialog, the desktop app's installed printers).
 *
 * The same queue the server drains for network printers (print-queue.ts), so
 * every guarantee carries over: a ticket is a row before it is paper, one key
 * prints once, and a job that may already be on paper is never resent on its
 * own. The device holding the printer asks for its due jobs (`claimDeviceJobs`),
 * which moves them queued -> sending with the same conditional update the
 * server uses, sends the bytes, and says how it went (`settleDeviceJob`). This
 * is how Odoo's IoT box and QZ Tray put a USB printer behind a web till: the
 * machine it is plugged into prints, whoever took the order.
 *
 * Every asking also says the device is on, which is how a printer whose till
 * was switched off comes to count as unreachable (printers.ts) and its papers
 * go to its backup.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as queue from "./print-queue";
import * as print from "@polaris/core/receipt-print";

/** Jobs handed to a device at once: a few tickets, never a whole night's backlog in one answer. */
export const CLAIM_LIMIT = 5;
/** How often a check-in is written down; asking more often than this costs no write. */
const CHECK_IN_EVERY_MS = 30_000;

export const holderSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export interface DeviceJob {
    readonly id: string;
    readonly printerId: string;
    /** The bytes to send, base64: command bytes, or a page job for `system` and page printers. */
    readonly payload: string;
}

export const settleSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("printed") }).strict(),
    /** Nothing was written: the printer was not there, refused, or the device lost permission to it. */
    z.object({ kind: z.literal("not-sent"), problem: z.enum(print.PRINTER_PROBLEMS) }).strict(),
    /** The write started and broke: the ticket may be on paper. */
    z.object({ kind: z.literal("unknown") }).strict()
]);

export type SettleOutcome = z.infer<typeof settleSchema>;

/**
 * The due jobs of every printer this device holds, claimed for it, oldest
 * first. A device that holds nothing gets nothing and writes nothing.
 */
export async function claimDeviceJobs(rawHolder: string): Promise<DeviceJob[]> {
    const holder = holderSchema.parse(rawHolder);
    const now = new Date();
    const printers = await prisma.receiptPrinter.findMany({ where: { holder, transport: { not: "lan" } }, select: { id: true }, take: 500 });
    if (printers.length === 0) return [];
    const ids = printers.map((p) => p.id);
    await prisma.receiptPrinter.updateMany({
        where: { id: { in: ids }, OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - CHECK_IN_EVERY_MS) } }] },
        data: { checkedAt: now }
    });
    const due = await prisma.receiptPrintJob.findMany({
        where: { printerId: { in: ids }, state: "queued", nextAt: { lte: now } },
        orderBy: { createdAt: "asc" },
        select: { id: true, printerId: true, payload: true },
        take: CLAIM_LIMIT
    });
    const claimed: DeviceJob[] = [];
    for (const job of due) {
        const won = await prisma.receiptPrintJob.updateMany({
            where: { id: job.id, state: "queued" },
            data: { state: "sending", attempts: { increment: 1 }, nextAt: now }
        });
        if (won.count === 1) claimed.push({ id: job.id, printerId: job.printerId, payload: Buffer.from(job.payload).toString("base64") });
    }
    return claimed;
}

/**
 * What became of a job the device was handed. Only the device holding the
 * printer may settle it, and only while it is "sending": a late or repeated
 * answer changes nothing. Returns whether it was taken.
 */
export async function settleDeviceJob(rawHolder: string, jobId: string, raw: SettleOutcome): Promise<boolean> {
    const holder = holderSchema.parse(rawHolder);
    const outcome = settleSchema.parse(raw);
    const job = await prisma.receiptPrintJob.findUnique({
        where: { id: z.string().uuid().parse(jobId) },
        select: { id: true, state: true, attempts: true, createdAt: true, printerId: true, printer: { select: { holder: true } } }
    });
    if (!job || job.state !== "sending" || job.printer.holder !== holder) return false;
    const now = new Date();
    if (outcome.kind === "printed") {
        const done = await prisma.receiptPrintJob.updateMany({ where: { id: job.id, state: "sending" }, data: { state: "printed", printedAt: now, problem: null } });
        await prisma.receiptPrinter.update({ where: { id: job.printerId }, data: { problem: null, checkedAt: now } });
        return done.count === 1;
    }
    if (outcome.kind === "unknown") {
        const done = await prisma.receiptPrintJob.updateMany({ where: { id: job.id, state: "sending" }, data: { state: "uncertain", problem: "interrupted" } });
        return done.count === 1;
    }
    const expired = now.getTime() - job.createdAt.getTime() > queue.RETRY_FOR_MS;
    const done = await prisma.receiptPrintJob.updateMany({
        where: { id: job.id, state: "sending" },
        data: expired
            ? { state: "failed", problem: outcome.problem }
            : { state: "queued", problem: outcome.problem, nextAt: new Date(now.getTime() + queue.retryDelayMs(job.attempts + 1)) }
    });
    await prisma.receiptPrinter.update({ where: { id: job.printerId }, data: { problem: outcome.problem, checkedAt: now } });
    return done.count === 1;
}
