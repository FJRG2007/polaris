/**
 * An invoice's document, kept where every upload in Polaris goes (the
 * storage placement: this server, or the NAS the instance chose), so nothing
 * here knows a path. The row records `<storage target>:<uuid>`, never a path,
 * so a request can never be pointed at any other file; the type is read from
 * the bytes, never from what the browser said.
 *
 * Server-only.
 */

import { financeDb } from "./db";
import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import type { FinanceActor } from "./access";
import { MAX_INVOICE_FILE_BYTES, sniffInvoiceFile } from "../model/invoices";

const ROOT = "polaris/finance/invoices";
const LOCAL_FOLDER = "finance";
const KEY = /^([a-z0-9-]{1,64}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const pathOf = (id: string) => `${ROOT}/${id}.bin`;

/** The file name as shown and offered on download: no folders, no control characters, bounded. */
export function cleanFileName(name: string): string {
    const base = name.split(/[\\/]/).pop() ?? "";
    return base.replace(/[\u0000-\u001f\u007f"]/g, "").trim().slice(0, 200) || "invoice";
}

/** Stores the document of an invoice on the shelf, replacing the one it had. */
export async function attachInvoiceFile(actor: FinanceActor, invoiceId: string, bytes: Uint8Array, name: string): Promise<{ name: string; size: number; mime: string }> {
    if (bytes.length === 0 || bytes.length > MAX_INVOICE_FILE_BYTES) throw new FinanceRefusal("invoices.file.tooLarge");
    const mime = sniffInvoiceFile(bytes);
    if (!mime) throw new FinanceRefusal("invoices.file.unsupported");
    const db = await financeDb();
    const [invoice] = await db.query<{ file_key: string }>("SELECT file_key FROM invoice WHERE id = $1::uuid AND shelf_key = $2", invoiceId, actor.shelf.key);
    if (!invoice) throw new FinanceRefusal("errors.notFound");
    const id = randomUUID();
    let placed: { targetId: string };
    try {
        placed = await host.storageTarget.placeFile({
            target: await host.storageTarget.resolveTargetChoice(null),
            localFolder: LOCAL_FOLDER,
            folder: ROOT,
            path: pathOf(id),
            bytes,
            mime,
            what: "invoice"
        });
    } catch (caught) {
        console.error("polaris: finance could not store an invoice document:", caught);
        throw new FinanceRefusal("invoices.file.storage");
    }
    const fileName = cleanFileName(name);
    await db.execute(
        "UPDATE invoice SET file_key = $3, file_name = $4, file_size = $5, file_mime = $6, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2",
        invoiceId,
        actor.shelf.key,
        `${placed.targetId}:${id}`,
        fileName,
        bytes.length,
        mime
    );
    if (invoice.file_key) await removeInvoiceFile(invoice.file_key);
    return { name: fileName, size: bytes.length, mime };
}

/** The document of an invoice on the shelf, or null when it has none or it cannot be read. */
export async function readInvoiceFile(actor: FinanceActor, invoiceId: string): Promise<{ bytes: Uint8Array; name: string; mime: string } | null> {
    const db = await financeDb();
    const [row] = await db.query<{ file_key: string; file_name: string; file_mime: string }>("SELECT file_key, file_name, file_mime FROM invoice WHERE id = $1::uuid AND shelf_key = $2", invoiceId, actor.shelf.key);
    const match = row ? KEY.exec(row.file_key) : null;
    if (!row || !match) return null;
    let driver: Awaited<ReturnType<typeof host.storageTarget.driverForTarget>> | null = null;
    try {
        driver = await host.storageTarget.driverForTarget(match[1]!, LOCAL_FOLDER);
        const stream = await driver.readStream(pathOf(match[2]!));
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
        return { bytes: Buffer.concat(chunks), name: row.file_name, mime: row.file_mime || "application/octet-stream" };
    } catch (caught) {
        console.error(`polaris: finance could not read invoice document ${invoiceId}:`, caught);
        return null;
    } finally {
        await driver?.dispose?.().catch(() => undefined);
    }
}

/** Removes a stored document; a file already gone is not an error. */
export async function removeInvoiceFile(key: string): Promise<void> {
    const match = KEY.exec(key);
    if (!match) return;
    let driver: Awaited<ReturnType<typeof host.storageTarget.driverForTarget>> | null = null;
    try {
        driver = await host.storageTarget.driverForTarget(match[1]!, LOCAL_FOLDER);
        await driver.delete(pathOf(match[2]!));
    } catch (caught) {
        console.warn("polaris: finance could not remove an invoice document:", caught);
    } finally {
        await driver?.dispose?.().catch(() => undefined);
    }
}

/** Takes the document off an invoice, keeping the invoice. */
export async function detachInvoiceFile(actor: FinanceActor, invoiceId: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ file_key: string }>(
        "UPDATE invoice i SET file_key = '', file_name = '', file_size = NULL, file_mime = '', updated_at = now() FROM invoice old WHERE i.id = $1::uuid AND i.shelf_key = $2 AND old.id = i.id RETURNING old.file_key",
        invoiceId,
        actor.shelf.key
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    if (row.file_key) await removeInvoiceFile(row.file_key);
}
