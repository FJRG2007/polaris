/**
 * A shelf's accounts and cards. The balance is never stored: it is the
 * opening balance plus every movement on the account, summed in the database
 * in one query, so an edited or imported movement can never leave it stale.
 * Transfers count by their direction; a movement excluded from the balance
 * does not count at all.
 *
 * Server-only.
 */

import { logChange, nameOf } from "./history";
import { cents, financeDb } from "./db";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import type { FinanceActor } from "./access";
import type { AccountView } from "../model/views";
import type { AccountInput } from "../model/schemas";

/** The signed effect of one movement on its account's balance, as SQL over `movement m`. */
export const SIGNED_CENTS = `CASE WHEN m.type = 'income' OR (m.type = 'transfer' AND m.transfer_direction = 'in') THEN m.amount_cents
     WHEN m.type = 'expense' OR (m.type = 'transfer' AND m.transfer_direction = 'out') THEN -m.amount_cents ELSE 0 END`;

interface AccountRow {
    id: string;
    name: string;
    kind: string;
    bank_name: string;
    iban: string;
    card_last4: string;
    currency: string;
    opening_balance_cents: unknown;
    flow_cents: unknown;
    status: string;
    movements: unknown;
}

export async function listAccounts(actor: FinanceActor): Promise<AccountView[]> {
    const db = await financeDb();
    const rows = await db.query<AccountRow>(
        `SELECT a.id::text AS id, a.name, a.kind, a.bank_name, a.iban, a.card_last4, a.currency, a.opening_balance_cents, a.status,
                COALESCE(SUM(${SIGNED_CENTS}) FILTER (WHERE m.excluded_from_balance = false), 0) AS flow_cents,
                COUNT(m.id) AS movements
           FROM account a
           LEFT JOIN movement m ON m.account_id = a.id AND m.shelf_key = a.shelf_key
          WHERE a.shelf_key = $1 AND a.archived = false
          GROUP BY a.id
          ORDER BY a.is_primary DESC, lower(a.name)
          LIMIT 500`,
        actor.shelf.key
    );
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        kind: row.kind,
        bankName: row.bank_name,
        iban: row.iban,
        cardLast4: row.card_last4,
        currency: row.currency,
        openingBalanceCents: cents(row.opening_balance_cents),
        balanceCents: cents(row.opening_balance_cents) + cents(row.flow_cents),
        status: row.status,
        movements: cents(row.movements)
    }));
}

async function writeSaveAccount(actor: FinanceActor, input: AccountInput): Promise<string> {
    const db = await financeDb();
    const values = [actor.shelf.key, input.name, input.kind, input.bankName, input.iban, input.cardLast4, input.currency, input.openingBalanceCents] as const;
    try {
        if (input.id) {
            const [row] = await db.query<{ id: string }>(
                `UPDATE account SET name = $2, kind = $3, bank_name = $4, iban = $5, card_last4 = $6, currency = $7, opening_balance_cents = $8, updated_at = now()
                  WHERE id = $9::uuid AND shelf_key = $1 RETURNING id::text AS id`,
                ...values,
                input.id
            );
            if (!row) throw new FinanceRefusal("errors.notFound");
            return row.id;
        }
        const [row] = await db.query<{ id: string }>(
            `INSERT INTO account (shelf_key, name, kind, bank_name, iban, card_last4, currency, opening_balance_cents)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text AS id`,
            ...values
        );
        return row!.id;
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("errors.duplicateName");
        throw caught;
    }
}

/** Archived, never erased: its movements stay, and the account comes back if it is restored. */
async function writeArchiveAccount(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("UPDATE account SET archived = true, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

/** Refuses an account that is not on this shelf, so a movement can never be booked to somebody else's. */
export async function requireAccount(actor: FinanceActor, id: string): Promise<{ id: string; currency: string; name: string }> {
    const db = await financeDb();
    const [row] = await db.query<{ id: string; currency: string; name: string }>(
        "SELECT id::text AS id, currency, name FROM account WHERE id = $1::uuid AND shelf_key = $2 AND archived = false",
        id,
        actor.shelf.key
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    return row;
}

export async function saveAccount(actor: FinanceActor, input: AccountInput): Promise<string> {
    const result = await writeSaveAccount(actor, input);
    await logChange(actor, "account", result, input.id ? "update" : "create", input.name);
    return result;
}

export async function archiveAccount(actor: FinanceActor, id: string): Promise<void> {
    const name = await nameOf("account", id, actor.shelf.key);
    const result = await writeArchiveAccount(actor, id);
    await logChange(actor, "account", id, "delete", name);
    return result;
}
