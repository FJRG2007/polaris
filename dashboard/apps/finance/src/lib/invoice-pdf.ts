/**
 * An issued invoice as a PDF: who issues it and to whom, its number and days,
 * the lines, VAT and total, and the reference to put on the transfer. Built
 * on demand with Finance's own PDF writer and never stored.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { FinanceRefusal } from "./errors";
import type { FinanceActor } from "./access";
import { cents, day, financeDb } from "./db";
import { invoiceTotal } from "../model/invoices";
import { buildPdf, type PdfLine } from "../model/pdf";
import type { InvoiceItemInput } from "../model/schemas";

export async function buildInvoicePdf(actor: FinanceActor, id: string): Promise<{ fileName: string; bytes: Uint8Array }> {
    const db = await financeDb();
    const [row] = await db.query<{
        number: string;
        sender_name: string;
        sender_tax_id: string;
        recipient_name: string;
        recipient_tax_id: string;
        amount_cents: unknown;
        currency: string;
        issued_on: unknown;
        due_on: unknown;
        tax_bps: number | null;
        items: InvoiceItemInput[] | null;
        notes: string;
        payment_ref: string;
    }>("SELECT number, sender_name, sender_tax_id, recipient_name, recipient_tax_id, amount_cents, currency, issued_on, due_on, tax_bps, items, notes, payment_ref FROM invoice WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key);
    if (!row) throw new FinanceRefusal("errors.notFound");
    const { t, locale } = await financeTFor(actor.user.id);
    const currency = row.currency.trim();
    const money = (value: number) => new Intl.NumberFormat(locale, { style: "currency", currency }).format(value / 100);
    const date = (value: unknown) => new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${day(value)}T12:00:00Z`));
    const items = Array.isArray(row.items) ? row.items : [];
    const totals = invoiceTotal(items, row.tax_bps);
    const party = (name: string, taxId: string) => [name, taxId ? t("invoices.pdf.taxId", { id: taxId }) : ""].filter(Boolean).join(" - ");
    const title = t("invoices.pdf.title", { number: row.number || "-" });
    const lines: PdfLine[] = [
        { text: title, size: 18, bold: true },
        { text: t("invoices.pdf.issued", { date: date(row.issued_on) }), muted: true },
        ...(row.due_on ? [{ text: t("invoices.pdf.due", { date: date(row.due_on) }), muted: true }] : []),
        { text: t("invoices.pdf.from"), bold: true, gap: 10 },
        { text: party(row.sender_name, row.sender_tax_id) || "-" },
        { text: t("invoices.pdf.to"), bold: true, gap: 6 },
        { text: party(row.recipient_name, row.recipient_tax_id) || "-" },
        { text: t("invoices.pdf.lines"), size: 13, bold: true, gap: 12 },
        ...(items.length
            ? items.map((item) => ({ text: `${item.description}   ${t("invoices.pdf.lineQuantity", { quantity: item.quantity, price: money(item.unitCents) })}`, amount: money(Math.round(item.quantity * item.unitCents)) }))
            : [{ text: t("invoices.pdf.noLines"), muted: true }]),
        ...(items.length ? [{ text: t("invoices.pdf.subtotal"), amount: money(totals.subtotalCents), gap: 8 }] : []),
        ...(items.length && row.tax_bps ? [{ text: t("invoices.pdf.tax", { rate: row.tax_bps / 100 }), amount: money(totals.taxCents) }] : []),
        { text: t("invoices.pdf.total"), amount: money(cents(row.amount_cents)), bold: true, gap: 8 },
        ...(row.payment_ref ? [{ text: t("invoices.pdf.reference", { reference: row.payment_ref }), gap: 12 }] : []),
        ...(row.notes ? [{ text: row.notes, muted: true, gap: 8 }] : [])
    ];
    const bytes = buildPdf(lines, { title, footer: (page, pages) => t("invoices.pdf.footer", { page, pages }) });
    return { fileName: `${(row.number || "invoice").replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`, bytes };
}
