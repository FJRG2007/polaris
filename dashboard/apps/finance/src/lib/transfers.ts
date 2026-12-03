/**
 * Transfers paired by hand. The pairing after an import links only the legs it
 * is sure of and counts the rest "to review"; here a person picks the other
 * leg themselves, or takes a pair apart. A pair taken apart is marked
 * (`pair_dismissed`) so the next import does not put it back together. The
 * rules are `../model/pairing`.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { randomUUID } from "node:crypto";
import { FinanceRefusal } from "./errors";
import { financeDb } from "./db";
import type { FinanceActor } from "./access";
import type { MovementView } from "../model/views";
import { MOVEMENT_SELECT, movementView, releaseTransfer, type MovementRow } from "./movements";
import { MANUAL_PAIR_WINDOW_DAYS, legSide, manualPairRefusal, rankPairCandidates, type ManualLeg } from "../model/pairing";

const CANDIDATES = 20;

const shift = (isoDay: string, days: number) => new Date(Date.parse(`${isoDay}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const legOf = (view: MovementView): ManualLeg & { view: MovementView } => ({
    id: view.id,
    accountId: view.accountId,
    type: view.type,
    amountCents: view.amountCents,
    currency: view.currency.trim(),
    date: view.date,
    concept: view.concept,
    transferDirection: view.transferDirection,
    transferGroup: view.transferGroup,
    refunded: view.refunded,
    view
});

async function readMovements(actor: FinanceActor, ids: readonly string[]): Promise<MovementView[]> {
    const db = await financeDb();
    const rows = await db.query<MovementRow>(`${MOVEMENT_SELECT} WHERE m.shelf_key = $1 AND m.id = ANY($2::uuid[])`, actor.shelf.key, [...ids]);
    return rows.map(movementView);
}

/** The movements on the shelf's other accounts that could be this one's other leg, likeliest first. */
export async function pairCandidates(actor: FinanceActor, movementId: string): Promise<MovementView[]> {
    const [target] = await readMovements(actor, [movementId]);
    if (!target) throw new FinanceRefusal("errors.notFound");
    const side = legSide(target);
    if (target.transferGroup || !side || !target.accountId) return [];
    const db = await financeDb();
    // The other side, on another account, unpaired, within the window; amounts closest to this one first.
    const rows = await db.query<MovementRow>(
        `${MOVEMENT_SELECT}
          WHERE m.shelf_key = $1 AND m.id <> $2::uuid AND m.transfer_group IS NULL AND m.refunded = false
            AND m.account_id IS NOT NULL AND m.account_id <> $3::uuid
            AND m.date BETWEEN $4::date AND $5::date
            AND (CASE WHEN m.type = 'income' THEN 'in' WHEN m.type = 'expense' THEN 'out' ELSE m.transfer_direction END) = $6
          ORDER BY abs(m.amount_cents - $7), m.date DESC
          LIMIT 200`,
        actor.shelf.key,
        target.id,
        target.accountId,
        shift(target.date, -MANUAL_PAIR_WINDOW_DAYS),
        shift(target.date, MANUAL_PAIR_WINDOW_DAYS),
        side === "in" ? "out" : "in",
        target.amountCents
    );
    const ranked = rankPairCandidates(legOf(target), rows.map(movementView).map(legOf));
    return ranked.slice(0, CANDIDATES).map((leg) => leg.view);
}

/** Pairs two movements as one transfer between the shelf's own accounts. */
export async function pairByHand(actor: FinanceActor, firstId: string, secondId: string): Promise<void> {
    const db = await financeDb();
    const summary = await db.transaction(async (tx) => {
        // Both rows locked, so two people pairing the same leg at once cannot both win.
        const locked = await tx.query<{ id: string }>("SELECT id::text AS id FROM movement WHERE shelf_key = $1 AND id = ANY($2::uuid[]) FOR UPDATE", actor.shelf.key, [firstId, secondId]);
        if (locked.length !== 2) throw new FinanceRefusal("errors.notFound");
        const rows = await tx.query<MovementRow>(`${MOVEMENT_SELECT} WHERE m.shelf_key = $1 AND m.id = ANY($2::uuid[])`, actor.shelf.key, [firstId, secondId]);
        const first = rows.map(movementView).find((row) => row.id === firstId);
        const second = rows.map(movementView).find((row) => row.id === secondId);
        if (!first || !second) throw new FinanceRefusal("errors.notFound");
        const refusal = manualPairRefusal(legOf(first), legOf(second));
        if (refusal) throw new FinanceRefusal(refusal);
        const out = legSide(first) === "out" ? first : second;
        const into = out === first ? second : first;
        await tx.execute(
            `UPDATE movement SET type = 'transfer', transfer_group = $2::uuid, pair_dismissed = false,
                    transfer_direction = CASE WHEN id = $3::uuid THEN 'out' ELSE 'in' END, updated_at = now()
              WHERE shelf_key = $1 AND id IN ($3::uuid, $4::uuid) AND transfer_group IS NULL`,
            actor.shelf.key,
            randomUUID(),
            out.id,
            into.id
        );
        return `${out.concept} -> ${into.concept}`.slice(0, 200);
    });
    await logChange(actor, "movement", firstId, "update", summary);
}

/**
 * Takes a transfer apart: each leg goes back to money in or out (one typed as
 * a transfer by hand stays a transfer), and neither is paired again on its own.
 */
export async function unpairByHand(actor: FinanceActor, movementId: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ transfer_group: string | null; concept: string }>(
        "SELECT transfer_group::text AS transfer_group, concept FROM movement WHERE id = $1::uuid AND shelf_key = $2",
        movementId,
        actor.shelf.key
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    if (!row.transfer_group) throw new FinanceRefusal("transfers.notPaired");
    await db.execute("UPDATE movement SET pair_dismissed = true WHERE shelf_key = $1 AND transfer_group = $2::uuid", actor.shelf.key, row.transfer_group);
    await releaseTransfer(actor, row.transfer_group);
    await logChange(actor, "movement", movementId, "update", row.concept);
}
