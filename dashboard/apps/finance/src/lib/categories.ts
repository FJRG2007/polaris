/**
 * A shelf's categories and the rules that file movements under them.
 * A rule matches a merchant (the counterparty) or a word in the concept; a
 * category picked by hand is never overwritten by one (`category_source`).
 *
 * Server-only.
 */

import { logChange, nameOf } from "./history";
import { cents, financeDb } from "./db";
import { foldText } from "../model/text";
import { conceptIdentityKey } from "../model/concept";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import type { FinanceActor } from "./access";
import type { CategoryInput } from "../model/schemas";
import type { CategoryView, RuleView } from "../model/views";

export async function listCategories(actor: FinanceActor): Promise<CategoryView[]> {
    const db = await financeDb();
    const rows = await db.query<{ id: string; name: string; kind: string; color: string; movements: unknown; rules: unknown }>(
        `SELECT c.id::text AS id, c.name, c.kind, c.color,
                (SELECT COUNT(*) FROM movement m WHERE m.category_id = c.id) AS movements,
                (SELECT COUNT(*) FROM category_rule r WHERE r.category_id = c.id) AS rules
           FROM category c WHERE c.shelf_key = $1 ORDER BY lower(c.name) LIMIT 500`,
        actor.shelf.key
    );
    return rows.map((row) => ({ id: row.id, name: row.name, kind: row.kind, color: row.color, movements: cents(row.movements), rules: cents(row.rules) }));
}

async function writeSaveCategory(actor: FinanceActor, input: CategoryInput): Promise<string> {
    const db = await financeDb();
    try {
        if (input.id) {
            const [row] = await db.query<{ id: string }>(
                "UPDATE category SET name = $3, kind = $4, color = $5 WHERE id = $1::uuid AND shelf_key = $2 RETURNING id::text AS id",
                input.id,
                actor.shelf.key,
                input.name,
                input.kind,
                input.color
            );
            if (!row) throw new FinanceRefusal("errors.notFound");
            return row.id;
        }
        const [row] = await db.query<{ id: string }>(
            "INSERT INTO category (shelf_key, name, kind, color) VALUES ($1, $2, $3, $4) RETURNING id::text AS id",
            actor.shelf.key,
            input.name,
            input.kind,
            input.color
        );
        return row!.id;
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("errors.duplicateName");
        throw caught;
    }
}

/**
 * Removing a category leaves its movements uncategorized (the column is set to
 * null) and takes its rules with it; the movements themselves are untouched.
 */
async function writeRemoveCategory(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("DELETE FROM category WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

export async function requireCategory(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const [row] = await db.query<{ id: string }>("SELECT id::text AS id FROM category WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key);
    if (!row) throw new FinanceRefusal("errors.notFound");
}

export async function listRules(actor: FinanceActor): Promise<RuleView[]> {
    const db = await financeDb();
    const rows = await db.query<{ id: string; match_type: "merchant" | "concept"; match_value: string; category_id: string; category_name: string }>(
        `SELECT r.id::text AS id, r.match_type, r.match_value, r.category_id::text AS category_id, c.name AS category_name
           FROM category_rule r JOIN category c ON c.id = r.category_id
          WHERE r.shelf_key = $1 ORDER BY r.match_type, r.match_value LIMIT 1000`,
        actor.shelf.key
    );
    return rows.map((row) => ({ id: row.id, matchType: row.match_type, matchValue: row.match_value, categoryId: row.category_id, categoryName: row.category_name }));
}

/** One rule per (kind, text): saving the same text again moves it to the new category. */
export async function saveRule(actor: FinanceActor, input: { matchType: "merchant" | "concept"; matchValue: string; categoryId: string }): Promise<void> {
    await requireCategory(actor, input.categoryId);
    const db = await financeDb();
    await db.execute(
        `INSERT INTO category_rule (shelf_key, match_type, match_value, category_id) VALUES ($1, $2, $3, $4::uuid)
         ON CONFLICT (shelf_key, match_type, match_value) DO UPDATE SET category_id = EXCLUDED.category_id`,
        actor.shelf.key,
        input.matchType,
        input.matchType === "concept" ? conceptIdentityKey(input.matchValue) || foldText(input.matchValue).trim() : foldText(input.matchValue).replace(/\s+/g, " ").trim(),
        input.categoryId
    );
}

export async function removeRule(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("DELETE FROM category_rule WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}

export async function saveCategory(actor: FinanceActor, input: CategoryInput): Promise<string> {
    const result = await writeSaveCategory(actor, input);
    await logChange(actor, "category", result, input.id ? "update" : "create", input.name);
    return result;
}

export async function removeCategory(actor: FinanceActor, id: string): Promise<void> {
    const name = await nameOf("category", id, actor.shelf.key);
    const result = await writeRemoveCategory(actor, id);
    await logChange(actor, "category", id, "delete", name);
    return result;
}
