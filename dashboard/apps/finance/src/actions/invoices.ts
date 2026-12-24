"use server";

/**
 * Finance's server actions for invoices: the list, an invoice, its folder,
 * its steps, settling it (or a batch of them) by a movement or by hand, and
 * its PDF; and supplier prices recorded from a read purchase document. Every
 * input is parsed against its schema first; the server re-checks the caller's
 * permissions and shelf on every call.
 */

import * as schema from "../model/schemas";
import * as invoices from "../lib/invoices";
import { recordPrice } from "../lib/prices";
import { buildInvoicePdf } from "../lib/invoice-pdf";
import type { InvoicesView } from "../model/invoices";
import { invalid, outcome, type Outcome } from "../lib/outcome";

type Candidates = Awaited<ReturnType<typeof invoices.settleCandidates>>;

export async function readInvoicesAction(raw: unknown): Promise<Outcome<{ invoices: InvoicesView; can: { manage: boolean; record: boolean } }>> {
    const input = schema.invoiceListInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => ({ invoices: await invoices.readInvoices(actor, input.data), can: { manage: actor.can.manage, record: actor.can.purchases } }));
}

export async function saveInvoiceAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.invoiceInput.safeParse(raw);
    if (!input.success) return invalid();
    // A received document can be filed by whoever records purchases; anything that owes money is the books'.
    const need = input.data.source === "received" && input.data.direction === null ? "finance.purchases" : "finance.manage";
    return outcome(need, (actor) => invoices.saveInvoice(actor, input.data));
}

export async function removeInvoiceAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.removeInvoice(actor, input.data.id), {}));
}

export async function saveInvoiceFolderAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.invoiceFolderInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.purchases", (actor) => invoices.saveFolder(actor, input.data));
}

export async function removeInvoiceFolderAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.removeFolder(actor, input.data.id), {}));
}

export async function moveInvoicesAction(raw: unknown): Promise<Outcome<{ moved: number }>> {
    const input = schema.invoiceMoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.purchases", async (actor) => ({ moved: await invoices.moveInvoices(actor, input.data.ids, input.data.folderId) }));
}

export async function settleInvoiceAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.invoiceSettleInput.safeParse(raw);
    if (!input.success) return invalid();
    const work = input.data;
    return outcome("finance.manage", async (actor) => {
        if (work.action === "manual") await invoices.markInvoicePaid(actor, work.id, work.paidOn);
        else if (work.action === "movement") await (work.kind === "batch" ? invoices.settleBatch(actor, work.id, work.movementId) : invoices.settleInvoice(actor, work.id, work.movementId));
        else await (work.kind === "batch" ? invoices.unsettleBatch(actor, work.id) : invoices.unsettleInvoice(actor, work.id));
        return {};
    });
}

export async function invoiceCandidatesAction(raw: unknown): Promise<Outcome<{ candidates: Candidates }>> {
    const input = schema.invoiceCandidatesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => ({ candidates: await invoices.settleCandidates(actor, input.data.kind, input.data.id, input.data.search) }));
}

export async function createInvoiceBatchAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.invoiceBatchInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", (actor) => invoices.createBatch(actor, input.data));
}

export async function addToInvoiceBatchAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.invoiceBatchMembersInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.addToBatch(actor, input.data.batchId, input.data.invoiceIds), {}));
}

export async function removeFromInvoiceBatchAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.removeFromBatch(actor, input.data.id), {}));
}

export async function cancelInvoiceBatchAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.cancelBatch(actor, input.data.id), {}));
}

export async function saveInvoiceStepAction(raw: unknown): Promise<Outcome<{ id: string }>> {
    const input = schema.invoiceStepInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", (actor) => invoices.saveStep(actor, input.data));
}

export async function removeInvoiceStepAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.removeStep(actor, input.data.id), {}));
}

export async function moveInvoiceStepAction(raw: unknown): Promise<Outcome<object>> {
    const input = schema.invoiceStepMoveInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.manage", async (actor) => (await invoices.moveStep(actor, input.data.id, input.data.by), {}));
}

/** The PDF as base64, for the browser to save; it is never stored. */
export async function invoicePdfAction(raw: unknown): Promise<Outcome<{ fileName: string; base64: string }>> {
    const input = schema.removeInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.view", async (actor) => {
        const made = await buildInvoicePdf(actor, input.data.id);
        return { fileName: made.fileName, base64: Buffer.from(made.bytes).toString("base64") };
    });
}

/** Lines a person confirmed from a read purchase document, each recorded as a price from that document. */
export async function recordDocumentPricesAction(raw: unknown): Promise<Outcome<{ recorded: number; alerts: number; reviews: number }>> {
    const input = schema.documentPricesInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("finance.purchases", async (actor) => {
        let alerts = 0;
        let reviews = 0;
        for (const line of input.data.lines) {
            const recorded = await recordPrice(actor, line, "document");
            if (recorded.status === "alert") alerts++;
            else if (recorded.status === "review") reviews++;
        }
        return { recorded: input.data.lines.length, alerts, reviews };
    });
}
