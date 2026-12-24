/**
 * Reading a receipt or an invoice for Finance, through Polaris's one document
 * reader (`host.documents.readReceipt`: a PDF's text layer, what the person's
 * device already read, then Polar's vision model). Finance never reads a
 * picture itself and never stores what was read: the answer is a suggestion
 * a person confirms before it becomes a movement, an invoice or a price.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import type { FinanceActor } from "./access";
import type { FinanceKey } from "../../messages";
import { fromReaderReceipt, type FinanceDocument } from "../model/documents";

/** The reader's refusal codes, as Finance words them. */
const FAILURE_KEYS: Record<string, FinanceKey> = {
    "not-configured": "documents.failure.notConfigured",
    unsupported: "documents.failure.unsupported",
    "too-large": "documents.failure.tooLarge",
    unreadable: "documents.failure.unreadable",
    limit: "documents.failure.limit",
    "rate-limited": "documents.failure.rateLimited",
    "provider-auth": "documents.failure.providerAuth",
    "provider-error": "documents.failure.providerError"
};

/** One read at a time per person: a form sent twice, or several files dropped at once, spends Polar's allowance for nothing. */
const reading = new Set<string>();

/** The reader's refusal as a sentence the screen shows, or null when it is not one. */
export function documentRefusal(caught: unknown): FinanceRefusal | null {
    if (!(caught instanceof Error) || caught.name !== "DocumentReadRefusal") return null;
    const key = FAILURE_KEYS[(caught as Error & { code?: string }).code ?? ""] ?? "documents.failure.providerError";
    return new FinanceRefusal(key);
}

/**
 * The document's fields in Finance's terms. The shelf's own name is passed
 * as the owner, so a ticket is never filed with the business itself as its
 * supplier. No device read is sent: the browser has none to give here, so
 * the reader goes from the PDF's text layer to Polar's vision model.
 */
export async function readPurchaseDocument(actor: FinanceActor, bytes: Uint8Array): Promise<FinanceDocument> {
    if (reading.has(actor.user.id)) throw new FinanceRefusal("documents.failure.busy");
    reading.add(actor.user.id);
    try {
        const owner = [actor.shelf.orgName, actor.user.name].filter((name): name is string => Boolean(name && name.trim()));
        const read = await host.documents.readReceipt(actor.user.id, {
            bytes,
            owner: { names: owner.slice(0, 10) }
        });
        return fromReaderReceipt(read);
    } catch (caught) {
        const refusal = documentRefusal(caught);
        if (refusal) throw refusal;
        throw caught;
    } finally {
        reading.delete(actor.user.id);
    }
}
