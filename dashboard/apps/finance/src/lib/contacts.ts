/**
 * A shelf's contacts: the people and companies money goes to and comes from.
 * A contact's name is the person's own choice; every raw string a statement
 * named it by is kept as an alias, and matching runs off those (see
 * `model/contact-extract.ts`). A supplier is known first by its tax id.
 *
 * Server-only.
 */

import { cents, financeDb } from "./db";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import type { FinanceActor } from "./access";
import type { ContactView } from "../model/views";
import type { ContactInput } from "../model/schemas";
import { normalizeKey } from "../model/contact-extract";

interface ContactRow {
    id: string;
    name: string;
    tax_id: string;
    email: string;
    phone: string;
    notes: string;
    aliases: string[];
    auto_created: boolean;
    movements: unknown;
    totals: { currency: string; in_cents: number | string; out_cents: number | string }[] | null;
}

export async function listContacts(actor: FinanceActor, search = ""): Promise<ContactView[]> {
    const db = await financeDb();
    const rows = await db.query<ContactRow>(
        `SELECT c.id::text AS id, c.name, c.tax_id, c.email, c.phone, c.notes, c.aliases, c.auto_created,
                (SELECT COUNT(*) FROM movement m WHERE m.contact_id = c.id) AS movements,
                (SELECT json_agg(t) FROM (
                    SELECT m.currency,
                           SUM(m.amount_cents) FILTER (WHERE m.type = 'income') AS in_cents,
                           SUM(m.amount_cents) FILTER (WHERE m.type = 'expense') AS out_cents
                      FROM movement m WHERE m.contact_id = c.id GROUP BY m.currency) t) AS totals
           FROM contact c
          WHERE c.shelf_key = $1
            AND ($2 = '' OR c.name ILIKE '%' || $2 || '%' OR c.tax_id ILIKE '%' || $2 || '%' OR EXISTS (SELECT 1 FROM unnest(c.aliases) a WHERE a ILIKE '%' || $2 || '%'))
          ORDER BY lower(c.name)
          LIMIT 500`,
        actor.shelf.key,
        search.replace(/[%_\\]/g, (match) => `\\${match}`)
    );
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        taxId: row.tax_id,
        email: row.email,
        phone: row.phone,
        notes: row.notes,
        aliases: row.aliases ?? [],
        autoCreated: row.auto_created,
        movements: cents(row.movements),
        totals: (row.totals ?? []).map((total) => ({ currency: total.currency, inCents: cents(Number(total.in_cents ?? 0)), outCents: cents(Number(total.out_cents ?? 0)) }))
    }));
}

export async function saveContact(actor: FinanceActor, input: ContactInput): Promise<string> {
    const db = await financeDb();
    const values = [actor.shelf.key, input.name, input.taxId, input.email, input.phone, input.notes] as const;
    try {
        if (input.id) {
            const [row] = await db.query<{ id: string }>(
                `UPDATE contact SET name = $2, tax_id = $3, email = $4, phone = $5, notes = $6, auto_created = false, updated_at = now()
                  WHERE id = $7::uuid AND shelf_key = $1 RETURNING id::text AS id`,
                ...values,
                input.id
            );
            if (!row) throw new FinanceRefusal("errors.notFound");
            return row.id;
        }
        const [row] = await db.query<{ id: string }>(
            "INSERT INTO contact (shelf_key, name, tax_id, email, phone, notes) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::text AS id",
            ...values
        );
        return row!.id;
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("errors.duplicateName");
        throw caught;
    }
}

/** Adds a raw name the contact is known by; the same name written another way is not added twice. */
export async function addAlias(actor: FinanceActor, contactId: string, alias: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ aliases: string[]; name: string }>("SELECT aliases, name FROM contact WHERE id = $1::uuid AND shelf_key = $2", contactId, actor.shelf.key);
    if (!row) throw new FinanceRefusal("errors.notFound");
    const key = normalizeKey(alias);
    if ([row.name, ...(row.aliases ?? [])].some((known) => normalizeKey(known) === key)) return;
    await db.execute("UPDATE contact SET aliases = array_append(aliases, $3), updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", contactId, actor.shelf.key, alias);
}

export async function removeAlias(actor: FinanceActor, contactId: string, alias: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("UPDATE contact SET aliases = array_remove(aliases, $3), updated_at = now() WHERE id = $1::uuid AND shelf_key = $2", contactId, actor.shelf.key, alias));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

/**
 * Merges `mergeId` into `keepId`: its movements and payment methods move over,
 * its name and aliases become aliases of the kept one, and it is removed - all
 * in one transaction, so a failure leaves both as they were.
 */
export async function mergeContacts(actor: FinanceActor, keepId: string, mergeId: string): Promise<void> {
    const db = await financeDb();
    await db.transaction(async (tx) => {
        const rows = await tx.query<{ id: string; name: string; aliases: string[]; tax_id: string }>(
            "SELECT id::text AS id, name, aliases, tax_id FROM contact WHERE shelf_key = $1 AND id = ANY($2::uuid[]) FOR UPDATE",
            actor.shelf.key,
            [keepId, mergeId]
        );
        const keep = rows.find((row) => row.id === keepId);
        const gone = rows.find((row) => row.id === mergeId);
        if (!keep || !gone) throw new FinanceRefusal("errors.notFound");
        const seen = new Set([keep.name, ...(keep.aliases ?? [])].map(normalizeKey));
        const aliases = [...(keep.aliases ?? [])];
        for (const name of [gone.name, ...(gone.aliases ?? [])]) {
            if (seen.has(normalizeKey(name))) continue;
            seen.add(normalizeKey(name));
            aliases.push(name);
        }
        await tx.execute("UPDATE movement SET contact_id = $3::uuid, updated_at = now() WHERE shelf_key = $1 AND contact_id = $2::uuid", actor.shelf.key, mergeId, keepId);
        // A method both already had stays once: the duplicate is left on the merged contact and goes with it.
        await tx.execute(
            `UPDATE contact_payment_method p SET contact_id = $3::uuid
              WHERE p.shelf_key = $1 AND p.contact_id = $2::uuid
                AND NOT EXISTS (SELECT 1 FROM contact_payment_method k WHERE k.contact_id = $3::uuid AND k.kind = p.kind AND k.value = p.value AND k.identity_code = p.identity_code)`,
            actor.shelf.key,
            mergeId,
            keepId
        );
        await tx.execute(
            "UPDATE contact SET aliases = $3::text[], tax_id = CASE WHEN tax_id = '' THEN $4 ELSE tax_id END, updated_at = now() WHERE id = $2::uuid AND shelf_key = $1",
            actor.shelf.key,
            keepId,
            aliases,
            gone.tax_id
        );
        await tx.execute("DELETE FROM contact WHERE id = $2::uuid AND shelf_key = $1", actor.shelf.key, mergeId);
    });
}

export async function removeContact(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("DELETE FROM contact WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}
