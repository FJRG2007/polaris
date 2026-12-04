/**
 * Reads a receipt or an invoice the person chose, through Polaris's one
 * document reader, and answers with its fields in Finance's terms. Nothing is
 * stored: the answer prefills a form the person confirms. The body is the
 * file itself; size and type are checked before anything is read.
 */

import { financeT } from "../../../../lib/i18n";
import { requireActor } from "../../../../lib/access";
import { FinanceRefusal } from "../../../../lib/errors";
import { readPurchaseDocument } from "../../../../lib/documents";
import { MAX_INVOICE_FILE_BYTES, sniffInvoiceFile } from "../../../../model/invoices";

async function refused(key: ConstructorParameters<typeof FinanceRefusal>[0], status: number): Promise<Response> {
    return Response.json({ ok: false, error: (await financeT())(key) }, { status });
}

export async function POST(request: Request): Promise<Response> {
    try {
        const actor = await requireActor("finance.purchases");
        if (Number(request.headers.get("content-length") ?? 0) > MAX_INVOICE_FILE_BYTES) return await refused("invoices.file.tooLarge", 413);
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_INVOICE_FILE_BYTES) return await refused("invoices.file.tooLarge", 413);
        if (!sniffInvoiceFile(bytes)) return await refused("invoices.file.unsupported", 415);
        return Response.json({ ok: true, document: await readPurchaseDocument(actor, bytes) });
    } catch (caught) {
        if (caught instanceof FinanceRefusal) return Response.json({ ok: false, error: (await financeT())(caught.key, caught.values) }, { status: 422 });
        console.error("polaris: finance could not read a document:", caught);
        return await refused("errors.generic", 500);
    }
}
