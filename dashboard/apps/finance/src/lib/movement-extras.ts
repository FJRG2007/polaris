/**
 * What a movement carries beyond its own fields: a flag to look at it again,
 * the parts it was split into, and the Polaris notes linked to it. A split
 * keeps the original with the first part's amount and adds one movement per
 * other part pointing back at it, so the account's money never changes and
 * every total counts each part under its own category. Notes stay in Notes;
 * only their ids are kept, and each reader sees the ones Notes lets them read.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { cents, financeDb } from "./db";
import { host } from "@polaris/app-host";
import { FinanceRefusal } from "./errors";
import { movementView } from "./movements";
import type { FinanceActor } from "./access";
import { splitAddsUp } from "../model/payments";
import type { SplitInput } from "../model/schemas";
import type { LinkedNoteView, MovementDetailView } from "../model/views";

const noteActor = (actor: FinanceActor) => ({ id: actor.user.id, isAdmin: Boolean(actor.user.isAdmin) });

async function ownMovement(actor: FinanceActor, id: string) {
    const db = await financeDb();
    const [row] = await db.query<{ id: string; type: string; amount_cents: unknown; concept: string; split_of: string | null; refunded: boolean; parts: unknown }>(
        `SELECT m.id::text AS id, m.type, m.amount_cents, m.concept, m.split_of::text AS split_of, m.refunded,
                (SELECT count(*) FROM movement p WHERE p.split_of = m.id) AS parts
           FROM movement m WHERE m.id = $1::uuid AND m.shelf_key = $2`,
        id,
        actor.shelf.key
    );
    if (!row) throw new FinanceRefusal("errors.notFound");
    return row;
}

export async function setFlag(actor: FinanceActor, input: { id: string; flagged: boolean; note: string }): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("UPDATE movement SET flagged = $3, flag_note = $4, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", input.id, actor.shelf.key, input.flagged, input.flagged ? input.note : ""));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

export async function splitMovement(actor: FinanceActor, input: SplitInput): Promise<void> {
    const movement = await ownMovement(actor, input.movementId);
    if (movement.type === "transfer" || movement.refunded) throw new FinanceRefusal("split.notSplittable");
    if (movement.split_of || cents(movement.parts) > 0) throw new FinanceRefusal("split.alreadySplit");
    if (!splitAddsUp(cents(movement.amount_cents), input.parts)) throw new FinanceRefusal("split.mustAddUp");
    const categories = [...new Set(input.parts.map((part) => part.categoryId).filter((id): id is string => Boolean(id)))];
    const db = await financeDb();
    if (categories.length) {
        const [found] = await db.query<{ count: unknown }>("SELECT count(*) AS count FROM category WHERE shelf_key = $1 AND id = ANY($2::uuid[])", actor.shelf.key, categories);
        if (cents(found?.count) !== categories.length) throw new FinanceRefusal("errors.notFound");
    }
    const [first, ...rest] = input.parts;
    await db.transaction(async (tx) => {
        await tx.execute(
            `UPDATE movement SET amount_cents = $3, category_id = COALESCE($4::uuid, category_id), category_source = CASE WHEN $4::uuid IS NULL THEN category_source ELSE 'manual' END,
                    concept = CASE WHEN $5 = '' THEN concept ELSE $5 END, updated_at = now()
              WHERE id = $1::uuid AND shelf_key = $2`,
            movement.id,
            actor.shelf.key,
            first!.amountCents,
            first!.categoryId,
            first!.concept
        );
        for (const part of rest) {
            await tx.execute(
                `INSERT INTO movement (shelf_key, account_id, cost_center_id, type, amount_cents, currency, date, concept, notes, method, counterparty, reference,
                                       category_id, category_source, contact_id, source, excluded_from_balance, created_by, split_of)
                 SELECT shelf_key, account_id, cost_center_id, type, $3, currency, date, CASE WHEN $4 = '' THEN concept ELSE $4 END, '', method, counterparty, reference,
                        $5::uuid, CASE WHEN $5::uuid IS NULL THEN 'auto' ELSE 'manual' END, contact_id, 'manual', excluded_from_balance, $6::uuid, id
                   FROM movement WHERE id = $1::uuid AND shelf_key = $2`,
                movement.id,
                actor.shelf.key,
                part.amountCents,
                part.concept,
                part.categoryId,
                actor.user.id
            );
        }
    });
    await logChange(actor, "movement", movement.id, "update", movement.concept);
}

/** Puts the parts back into the original movement and removes them. */
export async function unsplitMovement(actor: FinanceActor, movementId: string): Promise<void> {
    const movement = await ownMovement(actor, movementId);
    const original = movement.split_of ?? movement.id;
    const db = await financeDb();
    await db.transaction(async (tx) => {
        const [sum] = await tx.query<{ total: unknown }>("SELECT COALESCE(SUM(amount_cents), 0) AS total FROM movement WHERE split_of = $1::uuid AND shelf_key = $2", original, actor.shelf.key);
        if (cents(sum?.total) === 0) throw new FinanceRefusal("split.notSplit");
        await tx.execute("DELETE FROM movement WHERE split_of = $1::uuid AND shelf_key = $2", original, actor.shelf.key);
        await tx.execute("UPDATE movement SET amount_cents = amount_cents + $3, updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", original, actor.shelf.key, cents(sum?.total));
    });
    await logChange(actor, "movement", original, "update", movement.concept);
}

export async function readMovementDetail(actor: FinanceActor, movementId: string): Promise<MovementDetailView> {
    const movement = await ownMovement(actor, movementId);
    const db = await financeDb();
    const original = movement.split_of ?? movement.id;
    const [links, parts, available] = await Promise.all([
        db.query<{ note_id: string }>("SELECT note_id FROM movement_note WHERE movement_id = $1::uuid ORDER BY created_at LIMIT 50", movement.id),
        db.query<Parameters<typeof movementView>[0]>(
            `SELECT m.id::text AS id, m.date, m.type, m.transfer_direction, m.amount_cents, m.currency, m.concept, m.notes, m.method, m.counterparty,
                    m.account_id::text AS account_id, a.name AS account_name, m.category_id::text AS category_id, c.name AS category_name, m.category_source,
                    m.contact_id::text AS contact_id, k.name AS contact_name, m.cost_center_id::text AS cost_center_id, m.source,
                    m.transfer_group::text AS transfer_group, m.refunded, m.refund_of::text AS refund_of, m.flagged, m.flag_note, m.split_of::text AS split_of, 0 AS split_parts
               FROM movement m LEFT JOIN account a ON a.id = m.account_id LEFT JOIN category c ON c.id = m.category_id LEFT JOIN contact k ON k.id = m.contact_id
              WHERE m.shelf_key = $2 AND (m.id = $1::uuid OR m.split_of = $1::uuid) ORDER BY m.split_of NULLS FIRST, m.created_at LIMIT 21`,
            original,
            actor.shelf.key
        ),
        host.notes.mayUse(noteActor(actor)).catch(() => false)
    ]);
    const notes = available && links.length ? await host.notes.byIds(noteActor(actor), links.map((link) => link.note_id)).catch(() => []) : [];
    return {
        notesAvailable: available,
        notes: notes.map((note): LinkedNoteView => ({ id: note.id, title: note.title, excerpt: note.excerpt })),
        parts: parts.length > 1 ? parts.map(movementView) : []
    };
}

export async function searchNotesFor(actor: FinanceActor, query: string): Promise<LinkedNoteView[]> {
    const found = await host.notes.search(noteActor(actor), query, 10);
    return found.map((note) => ({ id: note.id, title: note.title, excerpt: note.excerpt }));
}

export async function linkNote(actor: FinanceActor, movementId: string, noteId: string): Promise<void> {
    await ownMovement(actor, movementId);
    // Only a note the person can read in Notes may be linked.
    const [note] = await host.notes.byIds(noteActor(actor), [noteId]);
    if (!note) throw new FinanceRefusal("errors.notFound");
    const db = await financeDb();
    await db.execute("INSERT INTO movement_note (movement_id, note_id) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING", movementId, noteId);
}

export async function unlinkNote(actor: FinanceActor, movementId: string, noteId: string): Promise<void> {
    await ownMovement(actor, movementId);
    const db = await financeDb();
    await db.execute("DELETE FROM movement_note WHERE movement_id = $1::uuid AND note_id = $2", movementId, noteId);
}

/** Writes a note in the person's own Notes and links it. */
export async function createNoteFor(actor: FinanceActor, input: { movementId: string; title: string; body: string }): Promise<LinkedNoteView> {
    await ownMovement(actor, input.movementId);
    const made = await host.notes.create(noteActor(actor), { title: input.title, body: input.body, spaceId: null });
    if ("refused" in made) throw new FinanceRefusal("notes.cannotWrite");
    const db = await financeDb();
    await db.execute("INSERT INTO movement_note (movement_id, note_id) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING", input.movementId, made.id);
    return { id: made.id, title: input.title, excerpt: input.body.slice(0, 160) };
}
