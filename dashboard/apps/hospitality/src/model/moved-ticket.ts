/**
 * The paper a station gets when a check it is already cooking for changes
 * table: where it was, where it is now, and what of it is the station's. A
 * station that cooks from paper would otherwise send the plates to the old
 * table.
 *
 * Pure: the words come translated, the lines as they were when it moved.
 */

import { z } from "zod";
import type { TicketDocumentInput } from "./print-contract";

export const movedNoticeSchema = z.object({
    from: z.string(),
    to: z.string(),
    lines: z.array(z.object({ station: z.string(), name: z.string(), quantity: z.number().int() }))
});
export type MovedNotice = z.infer<typeof movedNoticeSchema>;

export interface MovedTicketInput {
    readonly stationName: string;
    /** "MOVED", printed large over the tables. */
    readonly title: string;
    readonly from: string;
    readonly to: string;
    readonly by: string;
    readonly lines: MovedNotice["lines"];
    readonly locale: string;
    readonly at: Date;
    readonly words: { readonly date: string; readonly by: string };
}

const clip = (text: string, max = 500) => text.slice(0, max);

export function movedTicket(input: MovedTicketInput): TicketDocumentInput {
    const { words, locale } = input;
    const big = { bold: true, large: true, align: "center" as const };
    return {
        version: 1,
        kind: "kitchen",
        currency: "EUR",
        locale,
        header: [
            { text: clip(input.stationName), bold: true, align: "center" },
            { text: clip(input.title), ...big },
            { text: clip(`${input.from || "-"} -> ${input.to || "-"}`), ...big }
        ],
        meta: [
            { label: words.date, value: new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(input.at) },
            ...(input.by ? [{ label: words.by, value: clip(input.by, 200) }] : [])
        ],
        lines: input.lines.map((l) => ({
            quantity: l.quantity,
            name: clip(l.name),
            unitPrice: 0,
            total: 0,
            modifiers: []
        })),
        buzz: true
    };
}
