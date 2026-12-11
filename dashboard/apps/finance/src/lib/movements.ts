/**
 * A shelf's movements: money in, money out, and moves between its own
 * accounts. Listed newest first in pages (keyset, never OFFSET), filtered in
 * the database. Every id a write names - account, category, contact, cost
 * center - is checked to be on the same shelf before anything is written.
 *
 * Server-only.
 */

import { logChange, nameOf } from "./history";
import { shelfSettings } from "./setup";
import { host } from "@polaris/app-host";
import { checkBudgets } from "./notify";
import { learnRule } from "./categories";
import { foldText } from "../model/text";
import { FinanceRefusal } from "./errors";
import { SIGNED_CENTS } from "./accounts";
import { cents, day, financeDb, type FinanceDb } from "./db";
import type { FinanceActor } from "./access";
import type { ExportInput, MovementInput, MovementListInput } from "../model/schemas";
import { simplifyConcept } from "../model/merchants";
import type { MovementPage, MovementView, OverviewView } from "../model/views";

export interface MovementRow {
    id: string;
    date: unknown;
    type: MovementView["type"];
    transfer_direction: MovementView["transferDirection"];
    amount_cents: unknown;
    currency: string;
    concept: string;
    notes: string;
    method: string;
    counterparty: string;
    account_id: string | null;
    account_name: string | null;
    category_id: string | null;
    category_name: string | null;
    category_source: "auto" | "manual";
    contact_id: string | null;
    contact_name: string | null;
    cost_center_id: string | null;
    source: MovementView["source"];
    transfer_group: string | null;
    refunded: boolean;
    refund_of: string | null;
    flagged: boolean;
    flag_note: string;
    split_of: string | null;
    split_parts: unknown;
}

export const MOVEMENT_SELECT = `SELECT m.id::text AS id, m.date, m.type, m.transfer_direction, m.amount_cents, m.currency, m.concept, m.notes, m.method, m.counterparty,
       m.account_id::text AS account_id, a.name AS account_name, m.category_id::text AS category_id, c.name AS category_name, m.category_source,
       m.contact_id::text AS contact_id, k.name AS contact_name, m.cost_center_id::text AS cost_center_id, m.source,
       m.transfer_group::text AS transfer_group, m.refunded, m.refund_of::text AS refund_of,
       m.flagged, m.flag_note, m.split_of::text AS split_of, (SELECT count(*) FROM movement p WHERE p.split_of = m.id) AS split_parts
  FROM movement m
  LEFT JOIN account a ON a.id = m.account_id
  LEFT JOIN category c ON c.id = m.category_id
  LEFT JOIN contact k ON k.id = m.contact_id`;

export function movementView(row: MovementRow): MovementView {
    return {
        id: row.id,
        date: day(row.date),
        type: row.type,
        transferDirection: row.transfer_direction,
        amountCents: cents(row.amount_cents),
        currency: row.currency,
        concept: row.concept,
        notes: row.notes,
        method: row.method,
        counterparty: row.counterparty,
        accountId: row.account_id,
        accountName: row.account_name ?? "",
        categoryId: row.category_id,
        categoryName: row.category_name ?? "",
        categorySource: row.category_source,
        contactId: row.contact_id,
        contactName: row.contact_name ?? "",
        costCenterId: row.cost_center_id,
        source: row.source,
        transferGroup: row.transfer_group,
        refunded: row.refunded,
        refundOf: row.refund_of,
        merchant: simplifyConcept(row.concept, row.counterparty),
        flagged: row.flagged ?? false,
        flagNote: row.flag_note ?? "",
        splitOf: row.split_of ?? null,
        splitParts: cents(row.split_parts)
    };
}

/** The most rows one export reads. */
export const EXPORT_LIMIT = 20_000;

export async function listMovements(actor: FinanceActor, input: MovementListInput): Promise<MovementPage> {
    const db = await financeDb();
    const search = input.search ? `%${foldText(input.search).replace(/[%_\\]/g, (match) => `\\${match}`)}%` : "";
    const rows = await db.query<MovementRow>(
        `${MOVEMENT_SELECT}
          WHERE m.shelf_key = $1
            AND ($2::uuid IS NULL OR m.account_id = $2::uuid)
            AND ($3::uuid IS NULL OR m.category_id = $3::uuid)
            AND ($4::text IS NULL OR m.type = $4::text)
            AND ($5::date IS NULL OR m.date >= $5::date)
            AND ($6::date IS NULL OR m.date <= $6::date)
            AND ($7 = '' OR lower(m.concept) LIKE $7 OR lower(m.counterparty) LIKE $7 OR lower(m.notes) LIKE $7)
            AND ($8::date IS NULL OR (m.date, m.id) < ($8::date, $9::uuid))
            AND ($11::boolean = false OR m.flagged)
          ORDER BY m.date DESC, m.id DESC
          LIMIT $10`,
        actor.shelf.key,
        input.accountId,
        input.categoryId,
        input.type,
        input.from,
        input.to,
        search,
        input.cursor?.date ?? null,
        input.cursor?.id ?? null,
        input.limit + 1,
        input.flagged
    );
    const more = rows.length > input.limit;
    const page = rows.slice(0, input.limit).map(movementView);
    const last = page.at(-1);
    return { rows: page, next: more && last ? { date: last.date, id: last.id } : null };
}

/** Every id the movement names must be on this shelf; an id from another shelf reads as not found. */
async function requireOwnIds(actor: FinanceActor, input: Pick<MovementInput, "accountId" | "categoryId" | "contactId" | "costCenterId">): Promise<void> {
    const db = await financeDb();
    const checks: [string, string | null][] = [
        ["account", input.accountId],
        ["category", input.categoryId],
        ["contact", input.contactId],
        ["cost_center", input.costCenterId]
    ];
    const [row] = await db.query<{ missing: unknown }>(
        `SELECT
            (CASE WHEN $2::uuid IS NULL OR EXISTS (SELECT 1 FROM account WHERE id = $2::uuid AND shelf_key = $1) THEN 0 ELSE 1 END)
          + (CASE WHEN $3::uuid IS NULL OR EXISTS (SELECT 1 FROM category WHERE id = $3::uuid AND shelf_key = $1) THEN 0 ELSE 1 END)
          + (CASE WHEN $4::uuid IS NULL OR EXISTS (SELECT 1 FROM contact WHERE id = $4::uuid AND shelf_key = $1) THEN 0 ELSE 1 END)
          + (CASE WHEN $5::uuid IS NULL OR EXISTS (SELECT 1 FROM cost_center WHERE id = $5::uuid AND shelf_key = $1) THEN 0 ELSE 1 END) AS missing`,
        actor.shelf.key,
        ...checks.map(([, id]) => id)
    );
    if (cents(row?.missing) > 0) throw new FinanceRefusal("errors.notFound");
}

export async function saveMovement(actor: FinanceActor, input: MovementInput): Promise<MovementView> {
    await requireOwnIds(actor, input);
    const db = await financeDb();
    // A transfer typed by hand leaves the account it is booked on; an edited one keeps the side it was on.
    const direction = input.type === "transfer" ? "out" : null;
    const [before] = input.id
        ? await db.query<{ transfer_group: string | null; category_id: string | null; counterparty: string }>(
              "SELECT transfer_group::text AS transfer_group, category_id::text AS category_id, counterparty FROM movement WHERE id = $1::uuid AND shelf_key = $2",
              input.id,
              actor.shelf.key
          )
        : [];
    const values = [
        actor.shelf.key,
        input.accountId,
        input.costCenterId,
        input.type,
        direction,
        input.amountCents,
        input.currency,
        input.date,
        input.concept,
        input.notes,
        input.method,
        input.categoryId,
        input.categoryId ? "manual" : "auto",
        input.contactId
    ] as const;
    const [row] = input.id
        ? await db.query<{ id: string }>(
              `UPDATE movement SET account_id = $2::uuid, cost_center_id = $3::uuid, type = $4,
                      transfer_direction = CASE WHEN $4 = 'transfer' THEN COALESCE(transfer_direction, $5) ELSE NULL END,
                      transfer_group = CASE WHEN $4 = 'transfer' THEN transfer_group ELSE NULL END, amount_cents = $6, currency = $7,
                      date = $8::date, concept = $9, notes = $10, method = $11, category_id = $12::uuid, category_source = $13, contact_id = $14::uuid, updated_at = now()
                WHERE id = $15::uuid AND shelf_key = $1 RETURNING id::text AS id`,
              ...values,
              input.id
          )
        : await db.query<{ id: string }>(
              `INSERT INTO movement (shelf_key, account_id, cost_center_id, type, transfer_direction, amount_cents, currency, date, concept, notes, method, category_id, category_source, contact_id, created_by)
               VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, $7, $8::date, $9, $10, $11, $12::uuid, $13, $14::uuid, $15::uuid) RETURNING id::text AS id`,
              ...values,
              actor.user.id
          );
    if (!row) throw new FinanceRefusal("errors.notFound");
    if (before?.transfer_group && input.type !== "transfer") await releaseTransfer(actor, before.transfer_group);
    // A category changed by hand is remembered for every movement like this one.
    if (before && input.categoryId && input.categoryId !== before.category_id) await learnRule(db, actor.shelf.key, { concept: input.concept, counterparty: before.counterparty }, input.categoryId);
    const [saved] = await db.query<MovementRow>(`${MOVEMENT_SELECT} WHERE m.id = $1::uuid AND m.shelf_key = $2`, row.id, actor.shelf.key);
    const view = movementView(saved!);
    if (!input.id) {
        // Its automations hear about it; a failure there never undoes the movement.
        await host.automations
            .emitOwnAppEvent({
                app: "finance",
                name: "finance.transaction-created",
                payload: { transactionId: view.id, amountCents: view.type === "expense" ? -view.amountCents : view.amountCents, currency: view.currency, description: view.concept },
                key: view.id,
                permission: "finance.view"
            })
            .catch((caught: unknown) => console.error("polaris: finance could not announce a movement:", caught));
    }
    if (view.type === "expense" && view.categoryId) void checkBudgets(actor, [view.categoryId]);
    await logChange(actor, "movement", view.id, input.id ? "update" : "create", view.concept);
    return view;
}

/**
 * The other leg of a transfer that stopped being one goes back to what its
 * bank said it was: money in or money out.
 */
export async function releaseTransfer(actor: FinanceActor, group: string): Promise<void> {
    const db = await financeDb();
    await db.execute(
        `UPDATE movement SET type = CASE transfer_direction WHEN 'in' THEN 'income' ELSE 'expense' END, transfer_direction = NULL, transfer_group = NULL, updated_at = now()
          WHERE shelf_key = $1 AND transfer_group = $2::uuid AND source <> 'manual'`,
        actor.shelf.key,
        group
    );
    await db.execute("UPDATE movement SET transfer_group = NULL, updated_at = now() WHERE shelf_key = $1 AND transfer_group = $2::uuid", actor.shelf.key, group);
}

async function writeRemoveMovement(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    // A refund whose purchase is gone is plain income again.
    await db.execute("UPDATE movement SET refunded = false, updated_at = now() WHERE refund_of = $1::uuid AND shelf_key = $2", id, actor.shelf.key);
    const [gone] = await db.query<{ transfer_group: string | null; refund_of: string | null; split_of: string | null; amount_cents: unknown }>(
        "DELETE FROM movement WHERE id = $1::uuid AND shelf_key = $2 RETURNING transfer_group::text AS transfer_group, refund_of::text AS refund_of, split_of::text AS split_of, amount_cents",
        id,
        actor.shelf.key
    );
    if (!gone) throw new FinanceRefusal("errors.notFound");
    // A removed part of a split goes back to the movement it was split from, so the account's money is unchanged.
    if (gone.split_of) await db.execute("UPDATE movement SET amount_cents = amount_cents + $3, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", gone.split_of, actor.shelf.key, cents(gone.amount_cents));
    if (gone.transfer_group) await releaseTransfer(actor, gone.transfer_group);
    // A purchase whose refund is gone counts as spending again.
    if (gone.refund_of) await db.execute("UPDATE movement SET refunded = false, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", gone.refund_of, actor.shelf.key);
}

/** Files many movements under one category by hand at once; only the shelf's own are touched. */
export async function setCategoryMany(actor: FinanceActor, ids: readonly string[], categoryId: string | null): Promise<number> {
    await requireOwnIds(actor, { accountId: null, categoryId, contactId: null, costCenterId: null });
    const db = await financeDb();
    const changed = await db.query<{ concept: string; counterparty: string }>(
        "UPDATE movement SET category_id = $3::uuid, category_source = 'manual', updated_at = now() WHERE shelf_key = $1 AND id = ANY($2::uuid[]) RETURNING concept, counterparty",
        actor.shelf.key,
        [...new Set(ids)],
        categoryId
    );
    await learnFrom(db, actor, changed, categoryId);
    return changed.length;
}

/** Learns a rule from each kind of movement filed by hand, once per key. */
async function learnFrom(db: FinanceDb, actor: FinanceActor, rows: readonly { concept: string; counterparty: string }[], categoryId: string | null): Promise<void> {
    if (!categoryId) return;
    const seen = new Set<string>();
    for (const row of rows.slice(0, 200)) {
        const key = `${row.counterparty}\u0000${row.concept}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await learnRule(db, actor.shelf.key, row, categoryId);
    }
}

/** Every movement the filters keep, newest first, up to `EXPORT_LIMIT`. */
export async function exportMovements(actor: FinanceActor, input: ExportInput): Promise<{ rows: MovementView[]; truncated: boolean }> {
    const page = await listMovements(actor, { ...input, cursor: null, limit: 1000 });
    const rows = [...page.rows];
    let next = page.next;
    while (next && rows.length < EXPORT_LIMIT) {
        const more = await listMovements(actor, { ...input, cursor: next, limit: 1000 });
        rows.push(...more.rows);
        next = more.next;
    }
    return { rows: rows.slice(0, EXPORT_LIMIT), truncated: next !== null || rows.length > EXPORT_LIMIT };
}

/** Files one movement under a category by hand; a rule never moves it again, and one is learned from it. */
export async function setMovementCategory(actor: FinanceActor, movementId: string, categoryId: string | null): Promise<void> {
    await requireOwnIds(actor, { accountId: null, categoryId, contactId: null, costCenterId: null });
    const db = await financeDb();
    const changed = await db.query<{ concept: string; counterparty: string }>(
        "UPDATE movement SET category_id = $3::uuid, category_source = 'manual', updated_at = now() WHERE id = $1::uuid AND shelf_key = $2 RETURNING concept, counterparty",
        movementId,
        actor.shelf.key,
        categoryId
    );
    if (changed.length === 0) throw new FinanceRefusal("errors.notFound");
    await learnFrom(db, actor, changed, categoryId);
}

/** The first of the month and today, in UTC, as the month's bounds. */
export function monthBounds(now: Date): { from: string; to: string } {
    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
}

export async function readOverview(actor: FinanceActor, now = new Date()): Promise<OverviewView> {
    const db = await financeDb();
    const { from, to } = monthBounds(now);
    const [settings, counts, balances, month, top, recent] = await Promise.all([
        shelfSettings(actor),
        db.query<{ accounts: unknown; movements: unknown }>(
            "SELECT (SELECT COUNT(*) FROM account WHERE shelf_key = $1 AND archived = false) AS accounts, (SELECT COUNT(*) FROM movement WHERE shelf_key = $1) AS movements",
            actor.shelf.key
        ),
        db.query<{ currency: string; cents: unknown }>(
            `SELECT a.currency, SUM(a.opening_balance_cents + COALESCE((SELECT SUM(${SIGNED_CENTS}) FROM movement m WHERE m.account_id = a.id AND m.excluded_from_balance = false), 0)) AS cents
               FROM account a WHERE a.shelf_key = $1 AND a.archived = false GROUP BY a.currency ORDER BY a.currency`,
            actor.shelf.key
        ),
        db.query<{ currency: string; income: unknown; expense: unknown }>(
            `SELECT currency, SUM(amount_cents) FILTER (WHERE type = 'income') AS income, SUM(amount_cents) FILTER (WHERE type = 'expense') AS expense
               FROM movement WHERE shelf_key = $1 AND refunded = false AND date BETWEEN $2::date AND $3::date GROUP BY currency ORDER BY currency`,
            actor.shelf.key,
            from,
            to
        ),
        db.query<{ name: string | null; currency: string; cents: unknown }>(
            `SELECT c.name, m.currency, SUM(m.amount_cents) AS cents FROM movement m LEFT JOIN category c ON c.id = m.category_id
              WHERE m.shelf_key = $1 AND m.type = 'expense' AND m.refunded = false AND m.date BETWEEN $2::date AND $3::date
              GROUP BY c.name, m.currency ORDER BY SUM(m.amount_cents) DESC LIMIT 5`,
            actor.shelf.key,
            from,
            to
        ),
        db.query<MovementRow>(`${MOVEMENT_SELECT} WHERE m.shelf_key = $1 ORDER BY m.date DESC, m.id DESC LIMIT 8`, actor.shelf.key)
    ]);
    return {
        mode: settings.mode,
        orgName: actor.shelf.orgName,
        accounts: cents(counts[0]?.accounts),
        movements: cents(counts[0]?.movements),
        balances: balances.map((row) => ({ currency: row.currency, cents: cents(row.cents) })),
        month: month.map((row) => ({ currency: row.currency, incomeCents: cents(row.income), expenseCents: cents(row.expense) })),
        topCategories: top.map((row) => ({ name: row.name ?? "", currency: row.currency, cents: cents(row.cents) })),
        recent: recent.map(movementView),
        can: actor.can
    };
}

export async function removeMovement(actor: FinanceActor, id: string): Promise<void> {
    const name = await nameOf("movement", id, actor.shelf.key);
    const result = await writeRemoveMovement(actor, id);
    await logChange(actor, "movement", id, "delete", name);
    return result;
}
