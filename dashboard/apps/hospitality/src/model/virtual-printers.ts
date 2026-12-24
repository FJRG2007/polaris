/**
 * Virtual printers: the names the venue routes papers to ("Kitchen", "Grill",
 * "Pastry", "Bar", "Terrace bar"), each printing on one of the printers on
 * the counter. Several can share a printer and still print papers of their
 * own, each headed by its name in large letters, so the cook at the grill
 * tears off only the grill's.
 *
 * Stored in `HospitalityVenue.printers.virtual` and read total: any shape is
 * accepted, anything unusable is left out. A venue that never made one has
 * every printer it owns as a virtual printer of the same id printing on
 * itself (`derived`), so every station already routed keeps printing exactly
 * as before, with no write. Pure.
 */

import type { TicketDocumentInput } from "./print-contract";

export const VIRTUAL_NAME_MAX = 40;
export const VIRTUAL_COPIES_MAX = 5;
export const VIRTUAL_MAX = 32;

export interface VirtualPrinter {
    readonly id: string;
    readonly name: string;
    /** The printer it prints on. */
    readonly printerId: string;
    /** Papers per print, 1 to 5. */
    readonly copies: number;
    /** One the venue never made: a printer standing for itself, printing as it always did. */
    readonly derived: boolean;
}

/** The entries the venue saved, read total: each needs an id, a name and a printer. */
export function storedVirtualPrinters(value: unknown): VirtualPrinter[] {
    const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as { virtual?: unknown }).virtual : undefined;
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: VirtualPrinter[] = [];
    for (const entry of raw) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        const { id, name, printerId, copies } = entry as Record<string, unknown>;
        if (typeof id !== "string" || id === "" || seen.has(id)) continue;
        if (typeof printerId !== "string" || printerId === "") continue;
        const label = typeof name === "string" ? name.trim().slice(0, VIRTUAL_NAME_MAX) : "";
        if (label === "") continue;
        seen.add(id);
        out.push({ id, name: label, printerId, copies: copyCount(copies), derived: false });
        if (out.length === VIRTUAL_MAX) break;
    }
    return out;
}

function copyCount(value: unknown): number {
    return typeof value === "number" && Number.isInteger(value) ? Math.min(VIRTUAL_COPIES_MAX, Math.max(1, value)) : 1;
}

/**
 * Every virtual printer of the venue: the ones it saved, then each printer
 * that has none of the same id, standing for itself. A saved one whose
 * printer was removed stays (the screen shows it as gone).
 */
export function readVirtualPrinters(value: unknown, physical: ReadonlyArray<{ id: string; name: string }>): VirtualPrinter[] {
    const stored = storedVirtualPrinters(value);
    const ids = new Set(stored.map((v) => v.id));
    const derived = physical.filter((p) => !ids.has(p.id)).map((p) => ({ id: p.id, name: p.name, printerId: p.id, copies: 1, derived: true }));
    return [...stored, ...derived];
}

/** The printer a routing target prints on: a virtual printer's, or the id itself (a printer routed directly). */
export function resolvePrinter(virtual: readonly VirtualPrinter[], target: string): string {
    return virtual.find((v) => v.id === target)?.printerId ?? target;
}

/**
 * A paper for a virtual printer: its name on top in large letters and as many
 * copies as it asks for. One standing for a printer prints as it always did.
 */
export function withVirtualHeader(document: TicketDocumentInput, printer: VirtualPrinter | undefined): TicketDocumentInput {
    if (!printer || printer.derived) return document;
    const header = [{ text: printer.name.toUpperCase(), align: "center" as const, bold: true, large: true }, ...(document.header ?? [])].slice(0, 20);
    return { ...document, header, copies: Math.max(document.copies ?? 1, printer.copies) };
}

/**
 * Every virtual printer on `from` moved onto `to`, in one step, for a printer
 * that broke. A printer routed directly (a station or a copy naming it, no
 * virtual printer of its id saved) gets one of its own id on `to`, so its
 * stations move too. The till and backups are left alone.
 */
export function reassigned(value: unknown, from: string, to: string, fromName: string | null, referenced: boolean): { virtual: VirtualPrinter[]; moved: number } {
    const stored = storedVirtualPrinters(value);
    let moved = 0;
    const virtual = stored.map((v) => {
        if (v.printerId !== from) return v;
        moved++;
        return { ...v, printerId: to };
    });
    if (referenced && !stored.some((v) => v.id === from)) {
        virtual.push({ id: from, name: (fromName ?? "").trim().slice(0, VIRTUAL_NAME_MAX) || from.slice(0, 8), printerId: to, copies: 1, derived: false });
        moved++;
    }
    return { virtual: virtual.slice(0, VIRTUAL_MAX), moved };
}

/** What is stored for each entry: the derived flag is never saved. */
export function storable(virtual: readonly VirtualPrinter[]): { id: string; name: string; printerId: string; copies: number }[] {
    return virtual.filter((v) => !v.derived).map(({ id, name, printerId, copies }) => ({ id, name, printerId, copies }));
}
