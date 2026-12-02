/**
 * Which printers are plugged into this device, and how to find each again.
 *
 * A browser hands a page a USB device, a serial port or a Bluetooth printer
 * only after a person picked it once; after that the page finds it again among
 * the ones it was allowed (`getDevices`, `getPorts`) by what it is - vendor and
 * product, serial number, Bluetooth id. That is what is kept here, in this
 * browser's storage, next to the id this device goes by (`holder`), which the
 * server keeps on the printer so it knows which device sends its tickets.
 *
 * Every read is validated, and storage that is missing, blocked or holds
 * something else reads as "nothing paired" rather than throwing.
 */

import { z } from "zod";

const HOLDER_KEY = "hospitality:print:holder";
const PAIRINGS_KEY = "hospitality:print:pairings";

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;
export const DEFAULT_BAUD = 9600;

const hex = z.number().int().min(0).max(0xffff);

export const pairingSchema = z.discriminatedUnion("transport", [
    z.object({ transport: z.literal("usb"), vendorId: hex, productId: hex, serialNumber: z.string().max(200).optional() }).strict(),
    z
        .object({
            transport: z.literal("serial"),
            usbVendorId: hex.optional(),
            usbProductId: hex.optional(),
            bluetoothServiceClassId: z.string().max(64).optional(),
            baudRate: z.number().int().min(1200).max(921_600)
        })
        .strict(),
    z.object({ transport: z.literal("bluetooth"), deviceId: z.string().min(1).max(200), name: z.string().max(200) }).strict(),
    z.object({ transport: z.literal("system") }).strict(),
    z.object({ transport: z.literal("desktop"), osPrinter: z.string().min(1).max(200) }).strict()
]);

export type Pairing = z.infer<typeof pairingSchema>;

const pairingsSchema = z.record(z.string().uuid(), pairingSchema);

export type Pairings = Record<string, Pairing>;

/** The storage the pairings live in; injectable so a test needs no browser. */
export interface KeyValue {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

function store(): KeyValue | null {
    try {
        return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
        return null;
    }
}

function randomId(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The id this device goes by for its printers, made on first use. Null when
 * the browser keeps nothing (a private window that refuses storage): such a
 * device cannot hold a printer, since it would forget it on the next load.
 */
export function holderId(storage: KeyValue | null = store()): string | null {
    if (!storage) return null;
    try {
        const kept = storage.getItem(HOLDER_KEY);
        if (kept && /^[A-Za-z0-9_-]{8,64}$/.test(kept)) return kept;
        const made = randomId();
        storage.setItem(HOLDER_KEY, made);
        return storage.getItem(HOLDER_KEY) === made ? made : null;
    } catch {
        return null;
    }
}

export function readPairings(storage: KeyValue | null = store()): Pairings {
    if (!storage) return {};
    try {
        const parsed = pairingsSchema.safeParse(JSON.parse(storage.getItem(PAIRINGS_KEY) ?? "{}"));
        return parsed.success ? parsed.data : {};
    } catch {
        return {};
    }
}

function writePairings(next: Pairings, storage: KeyValue | null): boolean {
    if (!storage) return false;
    try {
        storage.setItem(PAIRINGS_KEY, JSON.stringify(next));
        return true;
    } catch {
        return false;
    }
}

export function savePairing(printerId: string, pairing: Pairing, storage: KeyValue | null = store()): boolean {
    return writePairings({ ...readPairings(storage), [printerId]: pairingSchema.parse(pairing) }, storage);
}

export function forgetPairing(printerId: string, storage: KeyValue | null = store()): void {
    const next = { ...readPairings(storage) };
    delete next[printerId];
    writePairings(next, storage);
}
