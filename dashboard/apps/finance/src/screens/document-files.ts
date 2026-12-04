/**
 * The browser side of a document: reading a receipt or an invoice through
 * Finance's reader route, and storing or taking off an invoice's file. Each
 * answers with the server's own sentence when it refuses. Client-only.
 */

import type { FinanceDocument } from "../model/documents";
import { MAX_INVOICE_FILE_BYTES } from "../model/invoices";

/** What a document picker accepts: the types the server keeps. */
export const DOCUMENT_ACCEPT = "application/pdf,image/png,image/jpeg,image/webp";

async function answer<T>(response: Response, fallback: string): Promise<T> {
    const body = (await response.json().catch(() => null)) as ({ ok: true } & T) | { ok: false; error: string } | null;
    if (!body) throw new Error(fallback);
    if (!body.ok) throw new Error(body.error || fallback);
    return body;
}

/** The fields the reader found in a receipt or an invoice, for a form to prefill. Nothing is stored. */
export async function readDocumentFile(file: File, messages: { tooLarge: string; failed: string }): Promise<FinanceDocument> {
    if (file.size > MAX_INVOICE_FILE_BYTES) throw new Error(messages.tooLarge);
    const response = await fetch("/api/finance/documents", { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } });
    return (await answer<{ document: FinanceDocument }>(response, messages.failed)).document;
}

export async function uploadInvoiceFile(invoiceId: string, file: File, messages: { tooLarge: string; failed: string }): Promise<void> {
    if (file.size > MAX_INVOICE_FILE_BYTES) throw new Error(messages.tooLarge);
    const query = new URLSearchParams({ id: invoiceId, name: file.name });
    await answer(await fetch(`/api/finance/invoices/file?${query}`, { method: "POST", body: file, headers: { "content-type": "application/octet-stream" } }), messages.failed);
}

export async function removeInvoiceFile(invoiceId: string, failed: string): Promise<void> {
    await answer(await fetch(`/api/finance/invoices/file?${new URLSearchParams({ id: invoiceId })}`, { method: "DELETE" }), failed);
}

export function invoiceFileHref(invoiceId: string, download = false): string {
    return `/api/finance/invoices/file?${new URLSearchParams(download ? { id: invoiceId, download: "1" } : { id: invoiceId })}`;
}

/** Saves bytes the server sent as base64 under a file name. */
export function saveBase64(base64: string, fileName: string, type: string): void {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
