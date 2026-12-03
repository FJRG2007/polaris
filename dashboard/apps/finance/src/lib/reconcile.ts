/**
 * Pairs what an import brought in with what the shelf already held: the two
 * legs of a transfer between its own accounts become one transfer, and a
 * refund is linked to the purchase it gave back so neither counts as income
 * or spending. Only movements dated around the imported ones are read, never
 * the whole history. Re-running it changes nothing: a paired movement is not
 * a candidate again. The rules themselves are `../model/pairing`.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { cents, day, type FinanceDb } from "./db";
import { REFUND_WINDOW_DAYS, TRANSFER_WINDOW_DAYS, pairRefunds, pairTransfers, type RefundCandidate } from "../model/pairing";

type Queries = Pick<FinanceDb, "query" | "execute">;

export interface ReconcileResult {
    readonly transfers: number;
    readonly transfersToReview: number;
    readonly refunds: number;
}

interface LegRow {
    id: string;
    account_id: string | null;
    type: "income" | "expense" | "transfer";
    amount_cents: unknown;
    currency: string;
    date: unknown;
    concept: string;
    refunded: boolean;
    pair_dismissed: boolean;
}

const shift = (isoDay: string, days: number) => new Date(Date.parse(`${isoDay}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Reconcile the shelf's movements between `from` and `to` (the imported days). */
export async function reconcileShelf(db: Queries, shelfKey: string, from: string, to: string): Promise<ReconcileResult> {
    const rows = await db.query<LegRow>(
        `SELECT id::text AS id, account_id::text AS account_id, type, amount_cents, currency, date, concept, refunded, pair_dismissed
           FROM movement
          WHERE shelf_key = $1 AND transfer_group IS NULL AND refund_of IS NULL AND type IN ('income', 'expense')
            AND date BETWEEN $2::date AND $3::date
          ORDER BY date, id
          LIMIT 50000`,
        shelfKey,
        shift(from, -REFUND_WINDOW_DAYS),
        shift(to, TRANSFER_WINDOW_DAYS)
    );
    // A transfer somebody took apart by hand is not paired again on its own.
    const dismissed = new Set(rows.filter((row) => row.pair_dismissed).map((row) => row.id));
    const legs: RefundCandidate[] = rows.map((row) => ({
        id: row.id,
        accountId: row.account_id,
        type: row.type,
        amountCents: cents(row.amount_cents),
        currency: row.currency.trim(),
        date: day(row.date),
        concept: row.concept,
        refunded: row.refunded
    }));

    const nearby = legs.filter((leg) => leg.date >= shift(from, -TRANSFER_WINDOW_DAYS));
    const transfers = pairTransfers(nearby.filter((leg) => !leg.refunded && !dismissed.has(leg.id)));
    const paired = new Set<string>();
    for (const pair of transfers.linked) {
        const group = randomUUID();
        paired.add(pair.outId).add(pair.inId);
        // Both legs become a transfer; the direction each had is kept, since it still moves its account's balance.
        await db.execute(
            `UPDATE movement SET type = 'transfer', transfer_group = $2::uuid,
                    transfer_direction = CASE WHEN id = $3::uuid THEN 'out' ELSE 'in' END, updated_at = now()
              WHERE shelf_key = $1 AND id IN ($3::uuid, $4::uuid) AND transfer_group IS NULL`,
            shelfKey,
            group,
            pair.outId,
            pair.inId
        );
    }

    const remaining = legs.filter((leg) => !paired.has(leg.id));
    const refunds = pairRefunds(
        remaining.filter((leg) => leg.type === "income" && leg.date >= from),
        remaining.filter((leg) => leg.type === "expense")
    );
    for (const pair of refunds) {
        // Both sides leave income and spending; the credit names the purchase it gave back.
        await db.execute(
            `UPDATE movement SET refunded = true, refund_of = CASE WHEN id = $3::uuid THEN $2::uuid ELSE refund_of END, updated_at = now()
              WHERE shelf_key = $1 AND id IN ($2::uuid, $3::uuid)`,
            shelfKey,
            pair.purchaseId,
            pair.refundId
        );
    }
    return { transfers: transfers.linked.length, transfersToReview: transfers.toReview, refunds: refunds.length };
}
