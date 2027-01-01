/**
 * The VOID paper a station gets when something it already has is taken off:
 * the table large, VOID over it, the items struck as voided, and why. A
 * station that cooks from paper would otherwise make a dish nobody pays for.
 *
 * Pure: the words come translated, the lines as the order stored them.
 */

import { z } from "zod";
import { modifierLabel } from "./modifiers";
import type { TicketDocumentInput } from "./print-contract";
import type { PrintLine, PrintOrder, TicketWords } from "./order-tickets";

/** A VOID paper still owed, as the print outbox keeps it: the lines as they were when taken off. */
export const voidNoticeSchema = z.object({
    key: z.string(),
    reason: z.string(),
    lines: z.array(
        z
            .object({ id: z.string(), name: z.string(), quantity: z.number(), station: z.string(), status: z.string(), course: z.number(), modifiers: z.array(z.any()) })
            .passthrough()
    )
});
export interface VoidNotice {
    /** Unique per removal. */
    readonly key: string;
    readonly reason: string;
    readonly lines: readonly PrintLine[];
}

export interface VoidTicketWords {
    /** "VOID", printed large over the table. */
    readonly title: string;
    readonly reason: string;
    readonly by: string;
}

export interface VoidTicketInput {
    readonly stationName: string;
    readonly order: Pick<PrintOrder, "place" | "pickupNo" | "waiterName">;
    /** The lines taken off, as they were when the station got them. */
    readonly lines: readonly PrintLine[];
    readonly reason: string;
    readonly by: string;
    readonly locale: string;
    readonly at: Date;
    readonly words: Pick<TicketWords, "date" | "course" | "without"> & VoidTicketWords;
}

const clip = (text: string, max = 500) => text.slice(0, max);

export function voidTicket(input: VoidTicketInput): TicketDocumentInput {
    const { words, order, locale } = input;
    return {
        version: 1,
        kind: "kitchen",
        currency: "EUR",
        locale,
        header: [
            { text: clip(input.stationName), bold: true, align: "center" },
            { text: clip(words.title), bold: true, large: true, align: "center" },
            { text: clip(order.place || (order.pickupNo ? `#${order.pickupNo}` : "-")), bold: true, large: true, align: "center" }
        ],
        meta: [
            { label: words.date, value: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(input.at) },
            ...(input.by ? [{ label: words.by, value: clip(input.by, 200) }] : []),
            ...(input.reason ? [{ label: words.reason, value: clip(input.reason, 200) }] : [])
        ],
        lines: [...input.lines]
            .sort((a, b) => a.course - b.course)
            .map((l) => ({
                quantity: l.quantity,
                name: clip(l.name),
                unitPrice: 0,
                total: 0,
                modifiers: l.modifiers.filter((m) => !m.station || m.remove).map((m) => ({ label: clip(modifierLabel(m, words.without ?? ((name) => `- ${name}`)), 200), amount: 0 })),
                course: words.course(l.course),
                voided: true
            })),
        buzz: true
    };
}
