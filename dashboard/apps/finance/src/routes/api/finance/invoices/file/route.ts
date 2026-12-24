/**
 * An invoice's document: POST stores the body as the invoice's file
 * (`?id=<invoice>&name=<file name>`), GET gives it back, DELETE takes it off.
 * The invoice must be on the shelf the caller has open; the file is served
 * with the type read from its bytes, sandboxed, never sniffed by the browser.
 */

import { financeT } from "../../../../../lib/i18n";
import { requireActor } from "../../../../../lib/access";
import { FinanceRefusal } from "../../../../../lib/errors";
import { MAX_INVOICE_FILE_BYTES } from "../../../../../model/invoices";
import { attachInvoiceFile, detachInvoiceFile, readInvoiceFile } from "../../../../../lib/invoice-files";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function failure(caught: unknown): Promise<Response> {
    if (caught instanceof FinanceRefusal) return Response.json({ ok: false, error: (await financeT())(caught.key, caught.values) }, { status: 422 });
    console.error("polaris: finance invoice file request failed:", caught);
    return Response.json({ ok: false, error: (await financeT())("errors.generic") }, { status: 500 });
}

function invoiceId(request: Request): string | null {
    const id = new URL(request.url).searchParams.get("id") ?? "";
    return UUID.test(id) ? id : null;
}

export async function POST(request: Request): Promise<Response> {
    try {
        const actor = await requireActor("finance.purchases");
        const id = invoiceId(request);
        if (!id) throw new FinanceRefusal("errors.checkInput");
        if (Number(request.headers.get("content-length") ?? 0) > MAX_INVOICE_FILE_BYTES) throw new FinanceRefusal("invoices.file.tooLarge");
        const bytes = new Uint8Array(await request.arrayBuffer());
        const file = await attachInvoiceFile(actor, id, bytes, new URL(request.url).searchParams.get("name") ?? "");
        return Response.json({ ok: true, file });
    } catch (caught) {
        return failure(caught);
    }
}

export async function GET(request: Request): Promise<Response> {
    try {
        const actor = await requireActor("finance.view");
        const id = invoiceId(request);
        const file = id ? await readInvoiceFile(actor, id) : null;
        if (!file) return new Response(null, { status: 404 });
        const download = new URL(request.url).searchParams.get("download") === "1";
        return new Response(new Uint8Array(file.bytes), {
            headers: {
                "content-type": file.mime,
                "content-disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
                "cache-control": "private, no-store",
                "x-content-type-options": "nosniff",
                "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
            }
        });
    } catch (caught) {
        if (caught instanceof FinanceRefusal) return new Response(null, { status: 403 });
        return failure(caught);
    }
}

export async function DELETE(request: Request): Promise<Response> {
    try {
        const actor = await requireActor("finance.purchases");
        const id = invoiceId(request);
        if (!id) throw new FinanceRefusal("errors.checkInput");
        await detachInvoiceFile(actor, id);
        return Response.json({ ok: true });
    } catch (caught) {
        return failure(caught);
    }
}
