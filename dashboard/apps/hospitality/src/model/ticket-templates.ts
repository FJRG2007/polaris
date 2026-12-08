/**
 * Ticket templates: how each paper the venue prints looks - the customer's
 * receipt (and the bill, which shares it), a station's order, the VOID paper
 * and the X / Z report. A template adds the venue's own lines over and under
 * the paper, makes its name large, prints extra copies, and turns sections on
 * or off. The amounts, the lines and every legal field are never a template's:
 * they come from the same functions whatever the template says, so a template
 * cannot make a receipt add up differently.
 *
 * The editor previews a template by running a sample paper through the same
 * `applyTemplate` and the printer layer's own layout, so what it shows is what
 * prints.
 *
 * Stored as JSON on the venue, read total: a missing or damaged template is
 * the default, which prints exactly what the venue printed before templates.
 *
 * Pure.
 */

import { z } from "zod";
import type { TicketDocumentInput } from "./print-contract";

export const TEMPLATE_KINDS = ["receipt", "kitchen", "void", "report"] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

/** Longest line a template may add: the widest paper (80 mm, 48 columns) wraps anything longer. */
export const TEMPLATE_LINE_MAX = 64;
export const TEMPLATE_LINES_MAX = 4;

const lines = z.array(z.string().trim().max(TEMPLATE_LINE_MAX)).max(TEMPLATE_LINES_MAX).transform((list) => list.filter(Boolean));

export const ticketTemplateSchema = z.object({
    /** Lines under the venue's header (an offer, the wifi password, "Thank you"). */
    header: lines.default([]),
    /** Lines at the bottom, after the venue's own footer. */
    footer: lines.default([]),
    /** The venue's name (or the station's, on a station paper) printed large. */
    bigName: z.boolean().default(false),
    copies: z.number().int().min(1).max(3).default(1),
    /** The waiter's name on the paper. */
    waiter: z.boolean().default(true),
    /** The tax breakdown under the total (receipt). Only where the law allows leaving it off. */
    taxes: z.boolean().default(true),
    /** The QR that opens the receipt on the guest's phone (receipt). */
    qr: z.boolean().default(true),
    /** Beep on a printer with a buzzer (station and VOID papers). */
    buzz: z.boolean().default(true),
    /** The venue's logo over the header (receipt), when it has one. */
    logo: z.boolean().default(true)
});
export type TicketTemplate = z.infer<typeof ticketTemplateSchema>;

export const ticketTemplatesSchema = z.object(Object.fromEntries(TEMPLATE_KINDS.map((k) => [k, ticketTemplateSchema.optional()])) as Record<TemplateKind, z.ZodOptional<typeof ticketTemplateSchema>>);

export type TicketTemplates = Record<TemplateKind, TicketTemplate>;

export const DEFAULT_TEMPLATE: TicketTemplate = ticketTemplateSchema.parse({});

/** Which switches mean something on which paper: the editor shows only these. */
export const TEMPLATE_SWITCHES: Readonly<Record<TemplateKind, ReadonlyArray<"waiter" | "taxes" | "qr" | "buzz" | "logo">>> = {
    receipt: ["logo", "waiter", "taxes", "qr"],
    kitchen: ["waiter", "buzz"],
    void: ["buzz"],
    report: []
};

/** Every kind's template, each read on its own: one damaged kind never resets the others. */
export function readTemplates(raw: unknown): TicketTemplates {
    const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    return Object.fromEntries(
        TEMPLATE_KINDS.map((kind) => {
            const parsed = ticketTemplateSchema.safeParse(source[kind] ?? {});
            return [kind, parsed.success ? parsed.data : DEFAULT_TEMPLATE];
        })
    ) as TicketTemplates;
}

/** The template that draws a paper of this kind: a bill looks like the receipt. */
export function templateKindOf(kind: TicketDocumentInput["kind"], isVoid = false): TemplateKind | null {
    if (isVoid) return "void";
    if (kind === "receipt" || kind === "bill") return "receipt";
    if (kind === "kitchen") return "kitchen";
    if (kind === "report") return "report";
    return null;
}

/**
 * A paper with its template applied. `waiterLabel` is the word the paper
 * labels the waiter with, so the row can be found and left off. The QR is
 * left alone here: the receipt adds it after, only when the template keeps it.
 */
export function applyTemplate(document: TicketDocumentInput, template: TicketTemplate, waiterLabel?: string): TicketDocumentInput {
    const header = [...(document.header ?? [])];
    if (template.bigName && header[0]) header[0] = { ...header[0], bold: true, large: true };
    const added = template.header.map((text) => ({ text, align: "center" as const }));
    return {
        ...document,
        header: [...header, ...added],
        meta: template.waiter || !waiterLabel ? document.meta : (document.meta ?? []).filter((m) => m.label !== waiterLabel),
        totals: document.totals && !template.taxes ? { ...document.totals, taxes: [] } : document.totals,
        footer: [...(document.footer ?? []), ...template.footer.map((text) => ({ text, align: "center" as const }))],
        copies: template.copies,
        buzz: document.kind === "kitchen" ? template.buzz : document.buzz
    };
}
