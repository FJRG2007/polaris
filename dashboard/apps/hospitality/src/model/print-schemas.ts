/**
 * What the printer screens send, checked the same way in the form and on the
 * server. A network printer is found by its address on the local network (the
 * one it prints on its self-test page); one plugged into a till is found by
 * the device holding it. Anything else is refused before it is saved.
 */

import { z } from "zod";
import { isPrinterAddress } from "@polaris/core/receipt-print";

const id = z.string().uuid();

/** Trims the typed address, so a pasted " 192.168.1.50 " is the printer it names. */
export function normalizeAddress(value: string): string {
    return value.trim();
}

export function addressProblem(value: string): "empty" | "invalid" | null {
    const address = normalizeAddress(value);
    if (address === "") return "empty";
    return isPrinterAddress(address) ? null : "invalid";
}

/** How a printer is reached: over the network by the server, or by the till device it is plugged into. */
export const PRINTER_TRANSPORTS = ["lan", "usb", "serial", "bluetooth", "system", "desktop"] as const;
export type PrinterTransport = (typeof PRINTER_TRANSPORTS)[number];

export const COMMAND_SETS = ["escpos", "star", "page"] as const;
export type CommandSet = (typeof COMMAND_SETS)[number];

export const CODEPAGES = ["cp858", "cp1252", "cp850", "cp437"] as const;
export type Codepage = (typeof CODEPAGES)[number];

/** The id a till device keeps for the printers plugged into it. */
export const holderId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

/**
 * The connection a printer is saved with. A network printer needs its local
 * address; any other needs the device holding it; the print dialog only takes
 * a page, and the server cannot print a page over the network.
 */
export function connectionProblem(input: { transport: PrinterTransport; address: string; holder: string | null; commandSet: CommandSet }): "address" | "holder" | "commandSet" | null {
    if (input.transport === "lan") {
        if (addressProblem(input.address) !== null) return "address";
        return input.commandSet === "page" ? "commandSet" : null;
    }
    if (!input.holder) return "holder";
    if (input.transport === "system" && input.commandSet !== "page") return "commandSet";
    // A page needs a driver: only the print dialog and the desktop app's installed printers have one.
    if (input.commandSet === "page" && input.transport !== "system" && input.transport !== "desktop") return "commandSet";
    return null;
}

const printerFields = {
    venueId: id,
    name: z.string().trim().min(1).max(60),
    transport: z.enum(PRINTER_TRANSPORTS).default("lan"),
    address: z.string().max(40).default("").transform(normalizeAddress),
    paper: z.enum(["58", "76", "80"]).default("80"),
    commandSet: z.enum(COMMAND_SETS).default("escpos"),
    codepage: z.enum(CODEPAGES).default("cp858"),
    cutter: z.boolean().default(true),
    holder: holderId.nullable().default(null),
    deviceLabel: z.string().trim().max(120).nullable().default(null)
};

export const printerInput = z.object(printerFields).refine((input) => connectionProblem(input) === null);

/** A saved printer changed: the same fields, and which one. */
export const printerUpdateInput = z.object({ ...printerFields, printerId: id }).refine((input) => connectionProblem(input) === null);

/** The jobs of the printers this device holds. */
export const deviceJobsInput = z.object({ holder: holderId });

export const settleJobInput = z.object({
    holder: holderId,
    jobId: id,
    outcome: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("printed") }),
        z.object({ kind: z.literal("not-sent"), problem: z.enum(["paper-out", "cover-open", "error", "offline", "unreachable", "not-a-printer"]) }),
        z.object({ kind: z.literal("unknown") })
    ])
});

export const printerOnly = z.object({ venueId: id, printerId: id });

export const tillPrinterInput = z.object({ venueId: id, printerId: id.nullable() });

export const printRefundInput = z.object({ refundId: id });

/** A station is a category's routing name ("kitchen", "bar", or one the venue typed). */
const station = z.string().trim().min(1).max(40);

export const stationPrinterInput = z.object({ venueId: id, station, printerId: id.nullable() });

/** The printer that takes another's papers when it cannot (null: none). */
export const backupPrinterInput = z.object({ venueId: id, printerId: id, backupId: id.nullable() });

/** A virtual printer ("Grill") made or changed: its name, the printer it prints on and its copies. */
export const virtualPrinterInput = z.object({ venueId: id, id: id.optional(), name: z.string().trim().min(1).max(40), printerId: id, copies: z.number().int().min(1).max(5).default(1) });

export const virtualOnly = z.object({ venueId: id, virtualId: id });

/** Everything printing on one printer moved onto another. */
export const reassignInput = z.object({ venueId: id, from: id, to: id });

/** A station order printed again: the lines that were fired, and the stations whose paper did not come out (all of them when left out). */
export const printJobInput = z.object({ venueId: id, id });
export const printJobsInput = z.object({ venueId: id });

export const printKitchenInput = z.object({ orderId: id, lineIds: z.array(id).min(1).max(200), stations: z.array(station).min(1).max(20).optional() });
