/**
 * Invoices: issued and received, in folders, owed to the shelf or by it,
 * settled by a movement on their own or together in a batch, with a timeline
 * of steps. Every row is the shelf's, and every write checks that what it
 * names (a contact, a folder, a pending payment, a movement) is the shelf's
 * too. Settling never writes a movement: it links the one that already paid.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import type { FinanceActor } from "./access";
import type { FinanceKey } from "../../messages";
import { removeInvoiceFile } from "./invoice-files";
import { cents, day, financeDb, type FinanceDb } from "./db";
import type { InvoiceBatchInput, InvoiceDirection, InvoiceFolderInput, InvoiceInput, InvoiceItemInput, InvoiceListInput, InvoiceStepInput } from "../model/schemas";
import * as model from "../model/invoices";

type Db = Pick<FinanceDb, "query" | "execute">;

const today = () => new Date().toISOString().slice(0, 10);
const PAGE = 300;
/** How far back a movement is still offered as the payment of an open invoice. */
const MATCH_DAYS = 400;

const BATCH_REFUSALS: Record<NonNullable<ReturnType<typeof model.batchRefusal>>, FinanceKey> = {
    paid: "invoices.refused.paid",
    otherBatch: "invoices.refused.otherBatch",
    direction: "invoices.refused.direction",
    currency: "invoices.refused.currency"
};

async function requireOwn(db: Db, table: "contact" | "invoice_folder" | "pending_payment" | "invoice" | "invoice_batch", id: string | null, shelf: string): Promise<void> {
    if (id === null) return;
    // `table` is one of the literals above, never input.
    const [row] = await db.query<{ id: string }>(`SELECT id::text AS id FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, shelf);
    if (!row) throw new FinanceRefusal("errors.notFound");
}

/** A reference nobody on the shelf uses yet, on an invoice or a batch. */
async function freshReference(db: Db, shelf: string, direction: InvoiceDirection): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
        const reference = model.paymentReference(direction);
        const [taken] = await db.query<{ hit: number }>(
            "SELECT 1 AS hit FROM invoice WHERE shelf_key = $1 AND payment_ref = $2 UNION ALL SELECT 1 FROM invoice_batch WHERE shelf_key = $1 AND reference = $2 LIMIT 1",
            shelf,
            reference
        );
        if (!taken) return reference;
    }
    return `${direction === "receivable" ? "RCV" : "PAY"}-${Date.now().toString(36).toUpperCase()}`;
}

/** An invoice's title in a list or a history line. */
function titleOf(row: { alias: string; number: string; file_name: string; sender_name: string; recipient_name: string }): string {
    return row.alias || row.number || row.file_name || [row.sender_name, row.recipient_name].filter(Boolean).join(" -> ");
}

function readItems(value: unknown): InvoiceItemInput[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
        const one = item as Partial<InvoiceItemInput>;
        return typeof one.description === "string" && typeof one.quantity === "number" && typeof one.unitCents === "number" ? [{ description: one.description, quantity: one.quantity, unitCents: one.unitCents }] : [];
    });
}

// Reading ---------------------------------------------------------------------

type InvoiceRow = {
    id: string;
    source: "issued" | "received";
    number: string;
    alias: string;
    sender_name: string;
    sender_tax_id: string;
    recipient_name: string;
    recipient_tax_id: string;
    amount_cents: unknown;
    paid_cents: unknown;
    currency: string;
    direction: InvoiceDirection | null;
    contact_id: string | null;
    contact_name: string | null;
    payment_ref: string;
    issued_on: unknown;
    due_on: unknown;
    paid_on: unknown;
    settled_movement_id: string | null;
    movement_concept: string | null;
    batch_id: string | null;
    folder_id: string | null;
    pending_id: string | null;
    tax_bps: number | null;
    items: unknown;
    notes: string;
    file_key: string;
    file_name: string;
    file_size: number | null;
    file_mime: string;
};

const INVOICE_COLUMNS = `i.id::text AS id, i.source, i.number, i.alias, i.sender_name, i.sender_tax_id, i.recipient_name, i.recipient_tax_id, i.amount_cents, i.paid_cents, i.currency,
    i.direction, i.contact_id::text AS contact_id, k.name AS contact_name, i.payment_ref, i.issued_on, i.due_on, i.paid_on, i.settled_movement_id::text AS settled_movement_id,
    m.concept AS movement_concept, i.batch_id::text AS batch_id, i.folder_id::text AS folder_id, i.pending_id::text AS pending_id, i.tax_bps, i.items, i.notes,
    i.file_key, i.file_name, i.file_size, i.file_mime`;
const INVOICE_FROM = "invoice i LEFT JOIN contact k ON k.id = i.contact_id LEFT JOIN movement m ON m.id = i.settled_movement_id";

function toView(row: InvoiceRow, steps: readonly model.InvoiceStepView[], now: string): model.InvoiceView {
    const amountCents = cents(row.amount_cents);
    const paidCents = cents(row.paid_cents);
    const dueOn = row.due_on ? day(row.due_on) : null;
    const paidOn = row.paid_on ? day(row.paid_on) : null;
    return {
        id: row.id,
        source: row.source,
        number: row.number,
        alias: row.alias,
        senderName: row.sender_name,
        senderTaxId: row.sender_tax_id,
        recipientName: row.recipient_name,
        recipientTaxId: row.recipient_tax_id,
        amountCents,
        paidCents,
        currency: row.currency.trim(),
        direction: row.direction,
        state: model.invoiceState({ direction: row.direction, amountCents, paidCents, paidOn, dueOn }, now),
        contactId: row.contact_id,
        contactName: row.contact_name ?? "",
        paymentRef: row.payment_ref,
        issuedOn: day(row.issued_on),
        dueOn,
        paidOn,
        settledMovementId: row.settled_movement_id,
        settledMovementConcept: row.movement_concept ?? "",
        batchId: row.batch_id,
        folderId: row.folder_id,
        pendingId: row.pending_id,
        taxBps: row.tax_bps,
        items: readItems(row.items),
        notes: row.notes,
        file: row.file_key ? { name: row.file_name, size: row.file_size, mime: row.file_mime } : null,
        steps
    };
}

export async function readInvoices(actor: FinanceActor, input: InvoiceListInput, now = today()): Promise<model.InvoicesView> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    const where = ["i.shelf_key = $1"];
    const params: unknown[] = [shelf];
    if (input.folderId) {
        params.push(input.folderId);
        where.push(`i.folder_id = $${params.length}::uuid`);
    }
    if (input.view === "owed") where.push("i.direction IS NOT NULL AND i.paid_on IS NULL AND i.paid_cents < i.amount_cents");
    else if (input.view === "paid") where.push("(i.paid_on IS NOT NULL OR (i.amount_cents > 0 AND i.paid_cents >= i.amount_cents))");
    else if (input.view === "documents") where.push("i.direction IS NULL");
    if (input.search) {
        params.push(`%${input.search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`);
        const at = `$${params.length}`;
        where.push(`(i.number ILIKE ${at} OR i.alias ILIKE ${at} OR i.sender_name ILIKE ${at} OR i.recipient_name ILIKE ${at} OR i.payment_ref ILIKE ${at} OR i.file_name ILIKE ${at} OR k.name ILIKE ${at})`);
    }

    const [rows, folderRows, batchRows, owedRows, pendingRows] = await Promise.all([
        db.query<InvoiceRow>(`SELECT ${INVOICE_COLUMNS} FROM ${INVOICE_FROM} WHERE ${where.join(" AND ")} ORDER BY i.issued_on DESC, i.created_at DESC LIMIT ${PAGE + 1}`, ...params),
        db.query<{ id: string; name: string; parent_id: string | null; count: unknown }>(
            `SELECT f.id::text AS id, f.name, f.parent_id::text AS parent_id, (SELECT count(*) FROM invoice i WHERE i.folder_id = f.id) AS count
               FROM invoice_folder f WHERE f.shelf_key = $1 ORDER BY lower(f.name) LIMIT 500`,
            shelf
        ),
        db.query<{ id: string; direction: InvoiceDirection; reference: string; note: string; status: model.InvoiceBatchView["status"]; contact_id: string | null; contact_name: string | null; settled_on: unknown; movement_concept: string | null }>(
            `SELECT b.id::text AS id, b.direction, b.reference, b.note, b.status, b.contact_id::text AS contact_id, k.name AS contact_name, b.settled_on, m.concept AS movement_concept
               FROM invoice_batch b LEFT JOIN contact k ON k.id = b.contact_id LEFT JOIN movement m ON m.id = b.settled_movement_id
              WHERE b.shelf_key = $1 AND (b.status = 'open' OR b.updated_at > now() - interval '120 days') ORDER BY b.status = 'open' DESC, b.created_at DESC LIMIT 200`,
            shelf
        ),
        db.query<{ currency: string; direction: InvoiceDirection; left_cents: unknown; count: unknown }>(
            `SELECT currency, direction, sum(amount_cents - paid_cents) AS left_cents, count(*) AS count FROM invoice
              WHERE shelf_key = $1 AND direction IS NOT NULL AND paid_on IS NULL AND paid_cents < amount_cents GROUP BY currency, direction`,
            shelf
        ),
        db.query<{ id: string; concept: string }>("SELECT id::text AS id, concept FROM pending_payment WHERE shelf_key = $1 AND status = 'open' ORDER BY due_on NULLS LAST, created_at DESC LIMIT 200", shelf)
    ]);
    const truncated = rows.length > PAGE;
    const page = rows.slice(0, PAGE);

    const stepRows = page.length
        ? await db.query<{ id: string; invoice_id: string; label: string; status: model.InvoiceStepView["status"]; happened_on: unknown; note: string; movement_id: string | null; movement_concept: string | null }>(
              `SELECT s.id::text AS id, s.invoice_id::text AS invoice_id, s.label, s.status, s.happened_on, s.note, s.movement_id::text AS movement_id, m.concept AS movement_concept
                 FROM invoice_step s LEFT JOIN movement m ON m.id = s.movement_id WHERE s.invoice_id = ANY($1::uuid[]) ORDER BY s.position, s.created_at`,
              page.map((row) => row.id)
          )
        : [];
    const stepsOf = new Map<string, model.InvoiceStepView[]>();
    for (const row of stepRows) {
        stepsOf.set(row.invoice_id, [
            ...(stepsOf.get(row.invoice_id) ?? []),
            { id: row.id, label: row.label, status: row.status, happenedOn: row.happened_on ? day(row.happened_on) : null, note: row.note, movementId: row.movement_id, movementConcept: row.movement_concept ?? "" }
        ]);
    }
    const invoices = page.map((row) => toView(row, stepsOf.get(row.id) ?? [], now));

    // A batch's members are read whole, whatever page or filter the list is on.
    const memberRows = batchRows.length
        ? await db.query<{ id: string; batch_id: string; amount_cents: unknown; paid_cents: unknown; currency: string; paid_on: unknown }>(
              "SELECT id::text AS id, batch_id::text AS batch_id, amount_cents, paid_cents, currency, paid_on FROM invoice WHERE shelf_key = $1 AND batch_id = ANY($2::uuid[])",
              shelf,
              batchRows.map((row) => row.id)
          )
        : [];
    const batches: model.InvoiceBatchView[] = batchRows.map((row) => {
        const members = memberRows.filter((member) => member.batch_id === row.id);
        return {
            id: row.id,
            direction: row.direction,
            reference: row.reference,
            note: row.note,
            status: row.status,
            contactId: row.contact_id,
            contactName: row.contact_name ?? "",
            currency: members[0]?.currency.trim() ?? "",
            totalCents: members.reduce((sum, member) => sum + cents(member.amount_cents), 0),
            outstandingCents: members.reduce((sum, member) => sum + (member.paid_on ? 0 : Math.max(0, cents(member.amount_cents) - cents(member.paid_cents))), 0),
            settledOn: row.settled_on ? day(row.settled_on) : null,
            settledMovementConcept: row.movement_concept ?? "",
            invoiceIds: members.map((member) => member.id)
        };
    });

    const owed = new Map<string, model.OwedTotal>();
    for (const row of owedRows) {
        const currency = row.currency.trim();
        const before = owed.get(currency) ?? { currency, receivableCents: 0, receivableCount: 0, payableCents: 0, payableCount: 0 };
        owed.set(
            currency,
            row.direction === "receivable" ? { ...before, receivableCents: cents(row.left_cents), receivableCount: Number(row.count) } : { ...before, payableCents: cents(row.left_cents), payableCount: Number(row.count) }
        );
    }

    return {
        invoices,
        folders: folderRows.map((row): model.InvoiceFolderView => ({ id: row.id, name: row.name, parentId: row.parent_id, count: Number(row.count) })),
        batches,
        suggestions: actor.can.manage ? await settlementSuggestions(db, shelf) : [],
        owed: [...owed.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
        pending: pendingRows,
        truncated
    };
}

// Matching --------------------------------------------------------------------

/** Every open target: open batches on what their members still owe, and directional unpaid invoices outside a batch. */
async function openTargets(db: Db, shelf: string): Promise<model.SettlementTarget[]> {
    const rows = await db.query<{
        id: string;
        batch_id: string | null;
        direction: InvoiceDirection;
        currency: string;
        left_cents: unknown;
        payment_ref: string;
        contact_id: string | null;
        contact_name: string | null;
        aliases: string[] | null;
        sender_name: string;
        recipient_name: string;
        due_on: unknown;
        number: string;
        alias: string;
        file_name: string;
    }>(
        `SELECT i.id::text AS id, i.batch_id::text AS batch_id, i.direction, i.currency, i.amount_cents - i.paid_cents AS left_cents, i.payment_ref, i.contact_id::text AS contact_id,
                k.name AS contact_name, k.aliases, i.sender_name, i.recipient_name, i.due_on, i.number, i.alias, i.file_name
           FROM invoice i LEFT JOIN contact k ON k.id = i.contact_id LEFT JOIN invoice_batch b ON b.id = i.batch_id
          WHERE i.shelf_key = $1 AND i.direction IS NOT NULL AND i.paid_on IS NULL AND i.paid_cents < i.amount_cents AND (i.batch_id IS NULL OR b.status = 'open')
          LIMIT 2000`,
        shelf
    );
    const batchRows = await db.query<{ id: string; direction: InvoiceDirection; reference: string; contact_id: string | null; contact_name: string | null; aliases: string[] | null }>(
        "SELECT b.id::text AS id, b.direction, b.reference, b.contact_id::text AS contact_id, k.name AS contact_name, k.aliases FROM invoice_batch b LEFT JOIN contact k ON k.id = b.contact_id WHERE b.shelf_key = $1 AND b.status = 'open'",
        shelf
    );
    const targets: model.SettlementTarget[] = [];
    for (const row of rows) {
        if (row.batch_id) continue;
        targets.push({
            kind: "invoice",
            id: row.id,
            title: titleOf({ alias: row.alias, number: row.number, file_name: row.file_name, sender_name: row.sender_name, recipient_name: row.recipient_name }),
            direction: row.direction,
            currency: row.currency.trim(),
            outstandingCents: cents(row.left_cents),
            reference: row.payment_ref,
            contactId: row.contact_id,
            names: [row.contact_name ?? "", ...(row.aliases ?? []), row.sender_name, row.recipient_name].filter(Boolean),
            dueOn: row.due_on ? day(row.due_on) : null
        });
    }
    for (const batch of batchRows) {
        const members = rows.filter((row) => row.batch_id === batch.id);
        if (members.length === 0) continue;
        const outstanding = members.reduce((sum, row) => sum + cents(row.left_cents), 0);
        if (outstanding <= 0) continue;
        targets.push({
            kind: "batch",
            id: batch.id,
            title: batch.reference || batch.contact_name || "",
            direction: batch.direction,
            currency: members[0]!.currency.trim(),
            outstandingCents: outstanding,
            reference: batch.reference,
            contactId: batch.contact_id,
            names: [batch.contact_name ?? "", ...(batch.aliases ?? []), ...members.flatMap((row) => [row.sender_name, row.recipient_name])].filter(Boolean),
            dueOn: members.map((row) => (row.due_on ? day(row.due_on) : "")).filter(Boolean).sort()[0] ?? null
        });
    }
    return targets;
}

/** Movements that could still pay something: income or spending, not refunded, not already settling an invoice or a batch. */
async function freeMovements(db: Db, shelf: string): Promise<(model.SettlementMovement & { concept: string })[]> {
    const rows = await db.query<{ id: string; type: model.SettlementMovement["type"]; amount_cents: unknown; currency: string; date: unknown; concept: string; notes: string; reference: string; counterparty: string; contact_id: string | null }>(
        `SELECT m.id::text AS id, m.type, m.amount_cents, m.currency, m.date, m.concept, m.notes, m.reference, m.counterparty, m.contact_id::text AS contact_id
           FROM movement m
          WHERE m.shelf_key = $1 AND m.type IN ('income', 'expense') AND NOT m.refunded AND m.date > CURRENT_DATE - $2::int
            AND NOT EXISTS (SELECT 1 FROM invoice i WHERE i.settled_movement_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM invoice_batch b WHERE b.settled_movement_id = m.id)
          ORDER BY m.date DESC LIMIT 3000`,
        shelf,
        MATCH_DAYS
    );
    return rows.map((row) => ({
        id: row.id,
        type: row.type,
        amountCents: cents(row.amount_cents),
        currency: row.currency.trim(),
        date: day(row.date),
        text: [row.concept, row.notes, row.reference, row.counterparty].filter(Boolean).join(" "),
        contactId: row.contact_id,
        concept: row.concept || row.counterparty || row.notes
    }));
}

async function settlementSuggestions(db: Db, shelf: string): Promise<model.InvoiceSuggestionView[]> {
    const targets = await openTargets(db, shelf);
    if (targets.length === 0) return [];
    const movements = await freeMovements(db, shelf);
    const target = new Map(targets.map((one) => [one.id, one]));
    const movement = new Map(movements.map((one) => [one.id, one]));
    return model.suggestSettlements(targets, movements).map((match) => {
        const aim = target.get(match.targetId)!;
        const paid = movement.get(match.movementId)!;
        return { ...match, targetTitle: aim.title, outstandingCents: aim.outstandingCents, currency: aim.currency, movementConcept: paid.concept, movementDate: paid.date, movementCents: paid.amountCents };
    });
}

/**
 * Settles every open invoice or batch whose payment reference a movement
 * carries. Run after each import and bank sync; a reference is exact, so
 * nothing is asked. Returns how many were settled.
 */
export async function settleByReference(actor: FinanceActor): Promise<number> {
    const db = await financeDb();
    const targets = await openTargets(db, actor.shelf.key);
    if (!targets.some((target) => target.reference)) return 0;
    const exact = model.suggestSettlements(targets, await freeMovements(db, actor.shelf.key)).filter((match) => match.exact);
    let settled = 0;
    for (const match of exact) {
        try {
            if (match.kind === "batch") await settleBatch(actor, match.targetId, match.movementId);
            else await settleInvoice(actor, match.targetId, match.movementId);
            settled++;
        } catch (caught) {
            console.error("polaris: finance could not settle an invoice by its reference:", caught);
        }
    }
    return settled;
}

/** Movements that could settle an invoice or a batch, searched, the closest amount first. */
export async function settleCandidates(actor: FinanceActor, kind: "invoice" | "batch", id: string, search: string): Promise<{ id: string; concept: string; date: string; amountCents: number; currency: string }[]> {
    const db = await financeDb();
    const target = (await openTargets(db, actor.shelf.key)).find((one) => one.kind === kind && one.id === id);
    if (!target) throw new FinanceRefusal("invoices.refused.notOpen");
    const term = search.trim().toLowerCase();
    return (await freeMovements(db, actor.shelf.key))
        .filter((movement) => movement.currency === target.currency && movement.type === model.settlingType(target.direction) && (!term || movement.text.toLowerCase().includes(term)))
        .sort((a, b) => Math.abs(a.amountCents - target.outstandingCents) - Math.abs(b.amountCents - target.outstandingCents) || b.date.localeCompare(a.date))
        .slice(0, 30)
        .map((movement) => ({ id: movement.id, concept: movement.concept, date: movement.date, amountCents: movement.amountCents, currency: movement.currency }));
}

// Writing invoices --------------------------------------------------------------

export async function saveInvoice(actor: FinanceActor, input: InvoiceInput): Promise<{ id: string }> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    await Promise.all([requireOwn(db, "contact", input.contactId, shelf), requireOwn(db, "invoice_folder", input.folderId, shelf), requireOwn(db, "pending_payment", input.pendingId, shelf)]);
    const issued = input.source === "issued" && input.items.length > 0;
    const amountCents = issued ? model.invoiceTotal(input.items, input.taxBps).totalCents : (input.amountCents ?? 0);
    const items = input.source === "issued" ? input.items : [];
    const taxBps = input.source === "issued" ? input.taxBps : null;

    const before = input.id
        ? (await db.query<{ number: string; payment_ref: string; paid_on: unknown; batch_id: string | null; direction: InvoiceDirection | null }>("SELECT number, payment_ref, paid_on, batch_id::text AS batch_id, direction FROM invoice WHERE id = $1::uuid AND shelf_key = $2", input.id, shelf))[0]
        : undefined;
    if (input.id && !before) throw new FinanceRefusal("errors.notFound");
    // Whoever only records purchases files documents; an invoice somebody owes stays the managers'.
    if (!actor.can.manage && (input.direction !== null || before?.direction)) throw new FinanceRefusal("errors.forbidden");
    // A batched invoice keeps the batch's direction: the batch is paid as one.
    if (before?.batch_id && input.direction !== before.direction) throw new FinanceRefusal("invoices.refused.inBatch");

    let number = input.number;
    if (!number && input.source === "issued") {
        const year = Number(input.issuedOn.slice(0, 4));
        const taken = await db.query<{ number: string }>("SELECT number FROM invoice WHERE shelf_key = $1 AND number LIKE $2", shelf, `INV-${year}-%`);
        number = before?.number || model.nextInvoiceNumber(year, taken.map((row) => row.number));
    }
    const paymentRef = input.paymentRef || before?.payment_ref || (input.direction ? await freshReference(db, shelf, input.direction) : "");
    const values = [
        input.source,
        number,
        input.alias,
        input.senderName,
        input.senderTaxId,
        input.recipientName,
        input.recipientTaxId,
        amountCents,
        input.currency,
        input.direction,
        input.contactId,
        paymentRef,
        input.issuedOn,
        input.dueOn,
        input.folderId,
        input.pendingId,
        taxBps,
        JSON.stringify(items),
        input.notes
    ];
    try {
        if (input.id) {
            // A paid invoice stays paid, now for its new amount.
            await db.execute(
                `UPDATE invoice SET source = $3, number = $4, alias = $5, sender_name = $6, sender_tax_id = $7, recipient_name = $8, recipient_tax_id = $9, amount_cents = $10,
                        currency = $11, direction = $12, contact_id = $13::uuid, payment_ref = $14, issued_on = $15::date, due_on = $16::date, folder_id = $17::uuid,
                        pending_id = $18::uuid, tax_bps = $19, items = $20::jsonb, notes = $21,
                        paid_cents = CASE WHEN paid_on IS NOT NULL THEN $10 ELSE LEAST(paid_cents, $10) END, updated_at = now()
                  WHERE id = $1::uuid AND shelf_key = $2`,
                input.id,
                shelf,
                ...values
            );
            await logChange(actor, "invoice", input.id, "update", number || input.alias || input.senderName);
            return { id: input.id };
        }
        const [row] = await db.query<{ id: string }>(
            `INSERT INTO invoice (shelf_key, source, number, alias, sender_name, sender_tax_id, recipient_name, recipient_tax_id, amount_cents, currency, direction, contact_id,
                                  payment_ref, issued_on, due_on, folder_id, pending_id, tax_bps, items, notes, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid, $13, $14::date, $15::date, $16::uuid, $17::uuid, $18, $19::jsonb, $20, $21::uuid) RETURNING id::text AS id`,
            shelf,
            ...values,
            actor.user.id
        );
        await logChange(actor, "invoice", row!.id, "create", number || input.alias || input.senderName);
        return { id: row!.id };
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("invoices.refused.referenceTaken");
        throw caught;
    }
}

export async function removeInvoice(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ file_key: string; number: string; alias: string; sender_name: string }>(
        "DELETE FROM invoice WHERE id = $1::uuid AND shelf_key = $2 RETURNING file_key, number, alias, sender_name",
        id,
        actor.shelf.key
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    if (row.file_key) await removeInvoiceFile(row.file_key);
    await logChange(actor, "invoice", id, "delete", row.number || row.alias || row.sender_name);
}

// Folders -----------------------------------------------------------------------

export async function saveFolder(actor: FinanceActor, input: InvoiceFolderInput): Promise<{ id: string }> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    await requireOwn(db, "invoice_folder", input.parentId, shelf);
    if (input.id) {
        await requireOwn(db, "invoice_folder", input.id, shelf);
        // A folder cannot go inside itself or anything under it.
        if (input.parentId) {
            const [loop] = await db.query<{ hit: number }>(
                `WITH RECURSIVE up AS (SELECT id, parent_id FROM invoice_folder WHERE id = $1::uuid UNION ALL SELECT f.id, f.parent_id FROM invoice_folder f JOIN up ON f.id = up.parent_id)
                 SELECT 1 AS hit FROM up WHERE id = $2::uuid LIMIT 1`,
                input.parentId,
                input.id
            );
            if (loop) throw new FinanceRefusal("invoices.refused.folderLoop");
        }
        await db.execute("UPDATE invoice_folder SET name = $3, parent_id = $4::uuid WHERE id = $1::uuid AND shelf_key = $2", input.id, shelf, input.name, input.parentId);
        return { id: input.id };
    }
    const [row] = await db.query<{ id: string }>("INSERT INTO invoice_folder (shelf_key, name, parent_id) VALUES ($1, $2, $3::uuid) RETURNING id::text AS id", shelf, input.name, input.parentId);
    return { id: row!.id };
}

/** Removes a folder and the folders inside it; their invoices stay, outside any folder. */
export async function removeFolder(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ id: string }>("DELETE FROM invoice_folder WHERE id = $1::uuid AND shelf_key = $2 RETURNING id::text AS id", id, actor.shelf.key);
    if (!row) throw new FinanceRefusal("errors.notFound");
}

export async function moveInvoices(actor: FinanceActor, ids: readonly string[], folderId: string | null): Promise<number> {
    const db = await financeDb();
    await requireOwn(db, "invoice_folder", folderId, actor.shelf.key);
    const moved = await db.query<{ id: string }>("UPDATE invoice SET folder_id = $3::uuid, updated_at = now() WHERE shelf_key = $1 AND id = ANY($2::uuid[]) RETURNING id::text AS id", actor.shelf.key, [...ids], folderId);
    return moved.length;
}

// Settling ----------------------------------------------------------------------

async function movementFor(db: Db, shelf: string, movementId: string, direction: InvoiceDirection | null, currency: string): Promise<{ date: string }> {
    const [movement] = await db.query<{ type: string; currency: string; date: unknown; used: boolean }>(
        `SELECT m.type, m.currency, m.date,
                EXISTS (SELECT 1 FROM invoice i WHERE i.settled_movement_id = m.id) OR EXISTS (SELECT 1 FROM invoice_batch b WHERE b.settled_movement_id = m.id) AS used
           FROM movement m WHERE m.id = $1::uuid AND m.shelf_key = $2`,
        movementId,
        shelf
    );
    if (!movement) throw new FinanceRefusal("errors.notFound");
    if (movement.used) throw new FinanceRefusal("invoices.refused.movementUsed");
    if (direction && movement.type !== model.settlingType(direction)) throw new FinanceRefusal(direction === "receivable" ? "invoices.refused.needsIncome" : "invoices.refused.needsExpense");
    if (movement.currency.trim() !== currency) throw new FinanceRefusal("invoices.refused.currency");
    return { date: day(movement.date) };
}

async function loneInvoice(db: Db, shelf: string, id: string): Promise<{ direction: InvoiceDirection | null; currency: string; title: string }> {
    const [row] = await db.query<{ direction: InvoiceDirection | null; currency: string; batch_id: string | null; number: string; alias: string; file_name: string; sender_name: string; recipient_name: string }>(
        "SELECT direction, currency, batch_id::text AS batch_id, number, alias, file_name, sender_name, recipient_name FROM invoice WHERE id = $1::uuid AND shelf_key = $2",
        id,
        shelf
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    if (row.batch_id) throw new FinanceRefusal("invoices.refused.inBatch");
    return { direction: row.direction, currency: row.currency.trim(), title: titleOf(row) };
}

export async function settleInvoice(actor: FinanceActor, id: string, movementId: string): Promise<void> {
    const db = await financeDb();
    const invoice = await loneInvoice(db, actor.shelf.key, id);
    const movement = await movementFor(db, actor.shelf.key, movementId, invoice.direction, invoice.currency);
    await db.execute(
        "UPDATE invoice SET paid_cents = amount_cents, paid_on = $3::date, settled_movement_id = $4::uuid, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2",
        id,
        actor.shelf.key,
        movement.date,
        movementId
    );
    await logChange(actor, "invoice", id, "update", invoice.title);
}

export async function markInvoicePaid(actor: FinanceActor, id: string, paidOn: string): Promise<void> {
    const db = await financeDb();
    const invoice = await loneInvoice(db, actor.shelf.key, id);
    await db.execute("UPDATE invoice SET paid_cents = amount_cents, paid_on = $3::date, settled_movement_id = NULL, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key, paidOn);
    await logChange(actor, "invoice", id, "update", invoice.title);
}

export async function unsettleInvoice(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const invoice = await loneInvoice(db, actor.shelf.key, id);
    await db.execute("UPDATE invoice SET paid_cents = 0, paid_on = NULL, settled_movement_id = NULL, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key);
    await logChange(actor, "invoice", id, "update", invoice.title);
}

// Batches -----------------------------------------------------------------------

async function checkGroupable(db: Db, shelf: string, ids: readonly string[], direction: InvoiceDirection, batchId: string | null): Promise<void> {
    const rows = await db.query<{ currency: string; direction: InvoiceDirection | null; paid: boolean; batch_id: string | null }>(
        "SELECT currency, direction, (paid_on IS NOT NULL OR (amount_cents > 0 AND paid_cents >= amount_cents)) AS paid, batch_id::text AS batch_id FROM invoice WHERE shelf_key = $1 AND id = ANY($2::uuid[])",
        shelf,
        [...ids]
    );
    if (rows.length !== new Set(ids).size) throw new FinanceRefusal("errors.notFound");
    if (batchId) {
        const [member] = await db.query<{ currency: string }>("SELECT currency FROM invoice WHERE batch_id = $1::uuid LIMIT 1", batchId);
        if (member) rows.push({ currency: member.currency, direction, paid: false, batch_id: batchId });
    }
    const refusal = model.batchRefusal(
        rows.map((row) => ({ currency: row.currency.trim(), direction: row.direction, paid: row.paid, batchId: row.batch_id })),
        direction,
        batchId
    );
    if (refusal) throw new FinanceRefusal(BATCH_REFUSALS[refusal]);
}

async function openBatch(db: Db, shelf: string, id: string): Promise<{ direction: InvoiceDirection; contactId: string | null; status: string; reference: string }> {
    const [batch] = await db.query<{ direction: InvoiceDirection; contact_id: string | null; status: string; reference: string }>(
        "SELECT direction, contact_id::text AS contact_id, status, reference FROM invoice_batch WHERE id = $1::uuid AND shelf_key = $2",
        id,
        shelf
    );
    if (!batch) throw new FinanceRefusal("errors.notFound");
    return { direction: batch.direction, contactId: batch.contact_id, status: batch.status, reference: batch.reference };
}

export async function createBatch(actor: FinanceActor, input: InvoiceBatchInput): Promise<{ id: string }> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    await requireOwn(db, "contact", input.contactId, shelf);
    await checkGroupable(db, shelf, input.invoiceIds, input.direction, null);
    const reference = input.reference || (await freshReference(db, shelf, input.direction));
    try {
        const id = await db.transaction(async (tx) => {
            const [row] = await tx.query<{ id: string }>(
                "INSERT INTO invoice_batch (shelf_key, direction, reference, note, contact_id) VALUES ($1, $2, $3, $4, $5::uuid) RETURNING id::text AS id",
                shelf,
                input.direction,
                reference,
                input.note,
                input.contactId
            );
            await tx.execute(
                "UPDATE invoice SET batch_id = $3::uuid, direction = $4, contact_id = COALESCE($5::uuid, contact_id), updated_at = now() WHERE shelf_key = $1 AND id = ANY($2::uuid[])",
                shelf,
                [...input.invoiceIds],
                row!.id,
                input.direction,
                input.contactId
            );
            return row!.id;
        });
        await logChange(actor, "invoice_batch", id, "create", reference);
        return { id };
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("invoices.refused.referenceTaken");
        throw caught;
    }
}

export async function addToBatch(actor: FinanceActor, batchId: string, invoiceIds: readonly string[]): Promise<void> {
    const db = await financeDb();
    const batch = await openBatch(db, actor.shelf.key, batchId);
    if (batch.status !== "open") throw new FinanceRefusal("invoices.refused.batchClosed");
    await checkGroupable(db, actor.shelf.key, invoiceIds, batch.direction, batchId);
    await db.execute(
        "UPDATE invoice SET batch_id = $3::uuid, direction = $4, contact_id = COALESCE($5::uuid, contact_id), updated_at = now() WHERE shelf_key = $1 AND id = ANY($2::uuid[])",
        actor.shelf.key,
        [...invoiceIds],
        batchId,
        batch.direction,
        batch.contactId
    );
    await logChange(actor, "invoice_batch", batchId, "update", batch.reference);
}

export async function removeFromBatch(actor: FinanceActor, invoiceId: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ batch_id: string | null; status: string | null }>(
        "SELECT i.batch_id::text AS batch_id, b.status FROM invoice i LEFT JOIN invoice_batch b ON b.id = i.batch_id WHERE i.id = $1::uuid AND i.shelf_key = $2",
        invoiceId,
        actor.shelf.key
    );
    if (!row?.batch_id) throw new FinanceRefusal("errors.notFound");
    if (row.status !== "open") throw new FinanceRefusal("invoices.refused.batchClosed");
    await db.execute("UPDATE invoice SET batch_id = NULL, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", invoiceId, actor.shelf.key);
}

export async function settleBatch(actor: FinanceActor, batchId: string, movementId: string): Promise<void> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    const batch = await openBatch(db, shelf, batchId);
    if (batch.status !== "open") throw new FinanceRefusal("invoices.refused.batchClosed");
    const [member] = await db.query<{ currency: string }>("SELECT currency FROM invoice WHERE batch_id = $1::uuid LIMIT 1", batchId);
    if (!member) throw new FinanceRefusal("invoices.refused.batchEmpty");
    const movement = await movementFor(db, shelf, movementId, batch.direction, member.currency.trim());
    await db.transaction(async (tx) => {
        await tx.execute("UPDATE invoice_batch SET status = 'settled', settled_movement_id = $3::uuid, settled_on = $4::date, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", batchId, shelf, movementId, movement.date);
        await tx.execute("UPDATE invoice SET paid_cents = amount_cents, paid_on = $3::date, settled_movement_id = $4::uuid, updated_at = now() WHERE batch_id = $1::uuid AND shelf_key = $2", batchId, shelf, movement.date, movementId);
    });
    await logChange(actor, "invoice_batch", batchId, "update", batch.reference);
}

/** A settled batch back to open, its invoices unpaid again. */
export async function unsettleBatch(actor: FinanceActor, batchId: string): Promise<void> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    const batch = await openBatch(db, shelf, batchId);
    if (batch.status !== "settled") throw new FinanceRefusal("invoices.refused.notOpen");
    await db.transaction(async (tx) => {
        await tx.execute("UPDATE invoice_batch SET status = 'open', settled_movement_id = NULL, settled_on = NULL, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", batchId, shelf);
        await tx.execute("UPDATE invoice SET paid_cents = 0, paid_on = NULL, settled_movement_id = NULL, updated_at = now() WHERE batch_id = $1::uuid AND shelf_key = $2", batchId, shelf);
    });
    await logChange(actor, "invoice_batch", batchId, "update", batch.reference);
}

/** An open batch given up: its invoices go back to being settled one by one. */
export async function cancelBatch(actor: FinanceActor, batchId: string): Promise<void> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    const batch = await openBatch(db, shelf, batchId);
    if (batch.status !== "open") throw new FinanceRefusal("invoices.refused.batchClosed");
    await db.transaction(async (tx) => {
        await tx.execute("UPDATE invoice_batch SET status = 'canceled', updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", batchId, shelf);
        await tx.execute("UPDATE invoice SET batch_id = NULL, updated_at = now() WHERE batch_id = $1::uuid AND shelf_key = $2", batchId, shelf);
    });
    await logChange(actor, "invoice_batch", batchId, "delete", batch.reference);
}

// Steps -------------------------------------------------------------------------

export async function saveStep(actor: FinanceActor, input: InvoiceStepInput): Promise<{ id: string }> {
    const db = await financeDb();
    const shelf = actor.shelf.key;
    await requireOwn(db, "invoice", input.invoiceId, shelf);
    if (input.movementId) {
        const [movement] = await db.query<{ id: string }>("SELECT id::text AS id FROM movement WHERE id = $1::uuid AND shelf_key = $2", input.movementId, shelf);
        if (!movement) throw new FinanceRefusal("errors.notFound");
    }
    if (input.id) {
        const updated = await db.query<{ id: string }>(
            `UPDATE invoice_step s SET label = $3, status = $4, happened_on = $5::date, note = $6, movement_id = $7::uuid
               FROM invoice i WHERE s.id = $1::uuid AND i.id = s.invoice_id AND i.shelf_key = $2 AND s.invoice_id = $8::uuid RETURNING s.id::text AS id`,
            input.id,
            shelf,
            input.label,
            input.status,
            input.happenedOn,
            input.note,
            input.movementId,
            input.invoiceId
        );
        if (!updated.length) throw new FinanceRefusal("errors.notFound");
        return { id: input.id };
    }
    const [row] = await db.query<{ id: string }>(
        `INSERT INTO invoice_step (invoice_id, label, status, position, happened_on, note, movement_id)
         VALUES ($1::uuid, $2, $3, (SELECT COALESCE(max(position), -1) + 1 FROM invoice_step WHERE invoice_id = $1::uuid), $4::date, $5, $6::uuid) RETURNING id::text AS id`,
        input.invoiceId,
        input.label,
        input.status,
        input.happenedOn,
        input.note,
        input.movementId
    );
    return { id: row!.id };
}

export async function removeStep(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const removed = await db.query<{ id: string }>("DELETE FROM invoice_step s USING invoice i WHERE s.id = $1::uuid AND i.id = s.invoice_id AND i.shelf_key = $2 RETURNING s.id::text AS id", id, actor.shelf.key);
    if (!removed.length) throw new FinanceRefusal("errors.notFound");
}

/** One place earlier or later in the timeline, swapped with its neighbor. */
export async function moveStep(actor: FinanceActor, id: string, by: -1 | 1): Promise<void> {
    const db = await financeDb();
    await db.transaction(async (tx) => {
        const [step] = await tx.query<{ invoice_id: string }>(
            "SELECT s.invoice_id::text AS invoice_id FROM invoice_step s JOIN invoice i ON i.id = s.invoice_id WHERE s.id = $1::uuid AND i.shelf_key = $2",
            id,
            actor.shelf.key
        );
        if (!step) throw new FinanceRefusal("errors.notFound");
        const order = await tx.query<{ id: string }>("SELECT id::text AS id FROM invoice_step WHERE invoice_id = $1::uuid ORDER BY position, created_at FOR UPDATE", step.invoice_id);
        const at = order.findIndex((row) => row.id === id);
        const to = at + by;
        if (to < 0 || to >= order.length) return;
        const ids = order.map((row) => row.id);
        [ids[at], ids[to]] = [ids[to]!, ids[at]!];
        await tx.execute("UPDATE invoice_step SET position = array_position($2::uuid[], id) WHERE invoice_id = $1::uuid", step.invoice_id, ids);
    });
}
