/**
 * What the printer screens send, checked the same way in the form and on the
 * server. A printer is found by its address on the local network (the one it
 * prints on its self-test page); anything else is refused before it is saved.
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

export const printerInput = z.object({
    venueId: id,
    name: z.string().trim().min(1).max(60),
    address: z.string().transform(normalizeAddress).refine((a) => addressProblem(a) === null),
    paper: z.enum(["58", "76", "80"]).default("80")
});

export const printerOnly = z.object({ venueId: id, printerId: id });

export const tillPrinterInput = z.object({ venueId: id, printerId: id.nullable() });

export const printRefundInput = z.object({ refundId: id });

/** A station is a category's routing name ("kitchen", "bar", or one the venue typed). */
const station = z.string().trim().min(1).max(40);

export const stationPrinterInput = z.object({ venueId: id, station, printerId: id.nullable() });

/** The printer that takes another's papers when it cannot (null: none). */
export const backupPrinterInput = z.object({ venueId: id, printerId: id, backupId: id.nullable() });

/** A station order printed again: the lines that were fired, and the stations whose paper did not come out (all of them when left out). */
export const printKitchenInput = z.object({ orderId: id, lineIds: z.array(id).min(1).max(200), stations: z.array(station).min(1).max(20).optional() });
