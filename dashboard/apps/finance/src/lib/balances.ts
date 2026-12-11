/**
 * An account's running balance and the balances its bank reported. The
 * books' balance is never stored: the running balance is a window over the
 * movements, and a reported balance (a statement's last line, a bank sync,
 * or one typed in) is compared with the books' balance at the end of its
 * day. A difference can be closed with an adjustment movement.
 *
 * Server-only.
 */

import { financeTFor } from "./i18n";
import { logChange } from "./history";
import { FinanceRefusal } from "./errors";
import { SIGNED_CENTS } from "./accounts";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import { balanceAdjustment } from "../model/payments";
import type { BalanceHistoryView, SnapshotView } from "../model/views";

const ROWS = 200;

type Queryable = Pick<Awaited<ReturnType<typeof financeDb>>, "query">;

async function ownAccount(actor: FinanceActor, accountId: string): Promise<{ currency: string; opening: number }> {
    const db = await financeDb();
    const [row] = await db.query<{ currency: string; opening_balance_cents: unknown }>("SELECT currency, opening_balance_cents FROM account WHERE id = $1::uuid AND shelf_key = $2", accountId, actor.shelf.key);
    if (!row) throw new FinanceRefusal("errors.notFound");
    return { currency: row.currency.trim(), opening: cents(row.opening_balance_cents) };
}

/** The books' balance of an account at the end of `onDay`. */
async function bookBalance(db: Queryable, accountId: string, onDay: string): Promise<number> {
    const [row] = await db.query<{ total: unknown }>(
        `SELECT a.opening_balance_cents + COALESCE((SELECT SUM(${SIGNED_CENTS}) FROM movement m
                 WHERE m.account_id = a.id AND m.shelf_key = a.shelf_key AND m.excluded_from_balance = false AND m.date <= $2::date), 0) AS total
           FROM account a WHERE a.id = $1::uuid`,
        accountId,
        onDay
    );
    return cents(row?.total);
}

/**
 * Keeps a balance the bank reported. One per account, day and source: a
 * second statement or sync for the same day replaces the first.
 */
export async function recordSnapshot(db: Queryable, input: { accountId: string; day: string; cents: number; source: "statement" | "bank" | "manual"; userId: string | null }): Promise<void> {
    await db.query(
        `INSERT INTO balance_snapshot (account_id, day, balance_cents, source, created_by) VALUES ($1::uuid, $2::date, $3, $4, $5::uuid)
         ON CONFLICT (account_id, day, source) DO UPDATE SET balance_cents = EXCLUDED.balance_cents, created_by = EXCLUDED.created_by, created_at = now()`,
        input.accountId,
        input.day,
        input.cents,
        input.source,
        input.userId
    );
}

/** A reported balance against the books' one for the same day. */
export async function compareSnapshot(db: Queryable, accountId: string, snapshot: { day: string; cents: number }): Promise<{ bookCents: number; differenceCents: number }> {
    const book = await bookBalance(db, accountId, snapshot.day);
    return { bookCents: book, differenceCents: snapshot.cents - book };
}

export async function readBalanceHistory(actor: FinanceActor, accountId: string): Promise<BalanceHistoryView> {
    const account = await ownAccount(actor, accountId);
    const db = await financeDb();
    const [rows, snapshots] = await Promise.all([
        // The running balance over every movement, the newest page of it shown.
        db.query<{ id: string; date: unknown; concept: string; signed: unknown; running: unknown }>(
            `SELECT id, date, concept, signed, running FROM (
                SELECT m.id::text AS id, m.date, m.concept, m.created_at, (${SIGNED_CENTS}) AS signed,
                       SUM(${SIGNED_CENTS}) OVER (ORDER BY m.date, m.created_at, m.id ROWS UNBOUNDED PRECEDING) AS running
                  FROM movement m WHERE m.account_id = $1::uuid AND m.shelf_key = $2 AND m.excluded_from_balance = false
             ) t ORDER BY date DESC, created_at DESC, id DESC LIMIT ${ROWS}`,
            accountId,
            actor.shelf.key
        ),
        db.query<{ id: string; day: unknown; source: SnapshotView["source"]; balance_cents: unknown; book: unknown }>(
            `SELECT s.id::text AS id, s.day, s.source, s.balance_cents,
                    a.opening_balance_cents + COALESCE((SELECT SUM(${SIGNED_CENTS}) FROM movement m
                        WHERE m.account_id = a.id AND m.shelf_key = a.shelf_key AND m.excluded_from_balance = false AND m.date <= s.day), 0) AS book
               FROM balance_snapshot s JOIN account a ON a.id = s.account_id
              WHERE s.account_id = $1::uuid AND a.shelf_key = $2 ORDER BY s.day DESC, s.created_at DESC LIMIT 30`,
            accountId,
            actor.shelf.key
        )
    ]);
    const history = rows.map((row) => ({ id: row.id, date: day(row.date), concept: row.concept, signedCents: cents(row.signed), balanceCents: account.opening + cents(row.running) }));
    return {
        accountId,
        currency: account.currency,
        balanceCents: history[0]?.balanceCents ?? account.opening,
        rows: history,
        snapshots: snapshots.map((row) => {
            const bank = cents(row.balance_cents);
            const book = cents(row.book);
            return { id: row.id, day: day(row.day), source: row.source, bankCents: bank, bookCents: book, differenceCents: bank - book };
        })
    };
}

export async function addSnapshot(actor: FinanceActor, input: { accountId: string; day: string; balanceCents: number }): Promise<void> {
    await ownAccount(actor, input.accountId);
    const db = await financeDb();
    await recordSnapshot(db, { accountId: input.accountId, day: input.day, cents: input.balanceCents, source: "manual", userId: actor.user.id });
    await logChange(actor, "snapshot", input.accountId, "create", input.day);
}

/**
 * Books the difference between a reported balance and the books' one on its
 * day, so they agree from then on. Refused when they already agree.
 */
export async function adjustToSnapshot(actor: FinanceActor, snapshotId: string): Promise<void> {
    const db = await financeDb();
    const [snapshot] = await db.query<{ account_id: string; day: unknown; balance_cents: unknown; currency: string }>(
        `SELECT s.account_id::text AS account_id, s.day, s.balance_cents, a.currency FROM balance_snapshot s JOIN account a ON a.id = s.account_id
          WHERE s.id = $1::uuid AND a.shelf_key = $2`,
        snapshotId,
        actor.shelf.key
    );
    if (!snapshot) throw new FinanceRefusal("errors.notFound");
    const onDay = day(snapshot.day);
    const adjustment = balanceAdjustment(await bookBalance(db, snapshot.account_id, onDay), cents(snapshot.balance_cents));
    if (!adjustment) throw new FinanceRefusal("balance.alreadyMatches");
    const { t } = await financeTFor(actor.user.id);
    const concept = t("balance.adjustmentConcept");
    const [made] = await db.query<{ id: string }>(
        `INSERT INTO movement (shelf_key, account_id, type, amount_cents, currency, date, concept, method, source, created_by)
         VALUES ($1, $2::uuid, $3, $4, $5, $6::date, $7, 'other', 'manual', $8::uuid) RETURNING id::text AS id`,
        actor.shelf.key,
        snapshot.account_id,
        adjustment.type,
        adjustment.amountCents,
        snapshot.currency.trim(),
        onDay,
        concept,
        actor.user.id
    );
    await logChange(actor, "movement", made?.id ?? null, "create", concept);
}
