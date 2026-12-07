/**
 * A shelf's categories and the rules that file movements under them (the
 * matching itself is `../model/rules`). A rule is typed on the Categories
 * screen or learned from a category picked by hand; a category picked by hand
 * is never overwritten by one (`category_source`).
 *
 * Server-only.
 */

import { logChange, nameOf } from "./history";
import { FinanceRefusal } from "./errors";
import { isUniqueViolation } from "./setup";
import type { FinanceActor } from "./access";
import { cents, financeDb, type FinanceDb } from "./db";
import type { CategoryInput, RuleInput } from "../model/schemas";
import { autoCategory, builtinCategoryMap, factsDirection, ruleKeyFor, storedMatchValue, type CategoryRuleLike, type RuleDirection, type RuleKind } from "../model/rules";
import type { CategoryView, RuleView } from "../model/views";

type Queries = Pick<FinanceDb, "query" | "execute">;

export async function listCategories(actor: FinanceActor): Promise<CategoryView[]> {
    const db = await financeDb();
    const rows = await db.query<{ id: string; name: string; kind: string; color: string; movements: unknown; rules: unknown }>(
        `SELECT c.id::text AS id, c.name, c.kind, c.color,
                (SELECT COUNT(*) FROM movement m WHERE m.category_id = c.id) AS movements,
                (SELECT COUNT(*) FROM categorization_rule r WHERE r.category_id = c.id) AS rules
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

interface RuleRow {
    id: string;
    match_type: RuleKind;
    match_value: string;
    category_id: string;
    min_cents: unknown;
    max_cents: unknown;
    direction: RuleDirection;
    origin: "typed" | "learned";
}

const RULE_COLUMNS = "r.id::text AS id, r.match_type, r.match_value, r.category_id::text AS category_id, r.min_cents, r.max_cents, r.direction, r.origin";

const ruleLike = (row: RuleRow): CategoryRuleLike => ({
    id: row.id,
    matchType: row.match_type,
    matchValue: row.match_value,
    categoryId: row.category_id,
    minCents: row.min_cents === null ? null : cents(row.min_cents),
    maxCents: row.max_cents === null ? null : cents(row.max_cents),
    direction: row.direction,
    origin: row.origin
});

/**
 * The rules a shelf typed before rules could be learned or narrowed lived in
 * `category_rule`; they move to `categorization_rule` the first time the
 * shelf's rules are read, and nothing writes the old table again.
 */
export async function adoptLegacyRules(db: Queries, shelfKey: string): Promise<void> {
    const [left] = await db.query<{ n: unknown; }>("SELECT COUNT(*) AS n FROM category_rule WHERE shelf_key = $1", shelfKey);
    if (cents(left?.n) === 0) return;
    await db.execute(
        `INSERT INTO categorization_rule (shelf_key, match_type, match_value, category_id, origin, created_at)
         SELECT shelf_key, match_type, match_value, category_id, 'typed', created_at FROM category_rule WHERE shelf_key = $1
         ON CONFLICT DO NOTHING`,
        shelfKey
    );
    await db.execute("DELETE FROM category_rule WHERE shelf_key = $1", shelfKey);
}

/** What filing on its own needs: the shelf's rules and its categories for the built-in table. */
export async function loadAutofile(db: Queries, shelfKey: string): Promise<{ rules: CategoryRuleLike[]; builtin: Map<string, string>; }> {
    await adoptLegacyRules(db, shelfKey);
    const [rules, categories] = await Promise.all([
        db.query<RuleRow>(`SELECT ${RULE_COLUMNS} FROM categorization_rule r WHERE r.shelf_key = $1 LIMIT 5000`, shelfKey),
        db.query<{ id: string; name: string; kind: string; }>("SELECT id::text AS id, name, kind FROM category WHERE shelf_key = $1 LIMIT 500", shelfKey)
    ]);
    return { rules: rules.map(ruleLike), builtin: builtinCategoryMap(categories) };
}

/** Counts each rule's new filings, so the list can say which rules are doing the work. */
export async function countRuleHits(db: Queries, shelfKey: string, ruleIds: readonly (string | null)[]): Promise<void> {
    const counts = new Map<string, number>();
    for (const id of ruleIds) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    if (counts.size === 0) return;
    await db.execute(
        `UPDATE categorization_rule r SET hits = r.hits + c.n
           FROM unnest($2::uuid[], $3::int[]) AS c(id, n)
          WHERE r.id = c.id AND r.shelf_key = $1`,
        shelfKey,
        [...counts.keys()],
        [...counts.values()]
    );
}

export async function listRules(actor: FinanceActor): Promise<RuleView[]> {
    const db = await financeDb();
    await adoptLegacyRules(db, actor.shelf.key);
    const rows = await db.query<RuleRow & { category_name: string; hits: unknown; }>(
        `SELECT ${RULE_COLUMNS}, r.hits, c.name AS category_name
           FROM categorization_rule r JOIN category c ON c.id = r.category_id
          WHERE r.shelf_key = $1 ORDER BY r.origin DESC, r.match_type, r.match_value LIMIT 1000`,
        actor.shelf.key
    );
    return rows.map((row) => {
        const rule = ruleLike(row);
        return {
            id: row.id,
            matchType: rule.matchType,
            matchValue: rule.matchValue,
            categoryId: rule.categoryId,
            categoryName: row.category_name,
            minCents: rule.minCents ?? null,
            maxCents: rule.maxCents ?? null,
            direction: rule.direction ?? "any",
            origin: rule.origin ?? "typed",
            hits: cents(row.hits)
        };
    });
}

/**
 * Saves a typed rule. One rule per (kind, text, direction, range): saving the
 * same one again moves it to the new category, and a learned rule with that
 * key becomes typed. Editing changes the rule in place. Movements already
 * filed on their own are filed again under the rules as they are now; the
 * answer says how many changed.
 */
export async function saveRule(actor: FinanceActor, input: RuleInput): Promise<{ id: string; refiled: number; }> {
    await requireCategory(actor, input.categoryId);
    const db = await financeDb();
    await adoptLegacyRules(db, actor.shelf.key);
    const values = [actor.shelf.key, input.matchType, storedMatchValue(input.matchType, input.matchValue), input.minCents, input.maxCents, input.direction, input.categoryId] as const;
    let id: string;
    try {
        const [row] = input.id
            ? await db.query<{ id: string; }>(
                  `UPDATE categorization_rule SET match_type = $2, match_value = $3, min_cents = $4, max_cents = $5, direction = $6, category_id = $7::uuid,
                          origin = 'typed', updated_at = now()
                    WHERE id = $8::uuid AND shelf_key = $1 RETURNING id::text AS id`,
                  ...values,
                  input.id
              )
            : await db.query<{ id: string; }>(
                  `INSERT INTO categorization_rule (shelf_key, match_type, match_value, min_cents, max_cents, direction, category_id)
                   VALUES ($1, $2, $3, $4, $5, $6, $7::uuid)
                   ON CONFLICT (shelf_key, match_type, match_value, direction, (COALESCE(min_cents, -1)), (COALESCE(max_cents, -1)))
                   DO UPDATE SET category_id = EXCLUDED.category_id, origin = 'typed', updated_at = now()
                   RETURNING id::text AS id`,
                  ...values
              );
        if (!row) throw new FinanceRefusal("errors.notFound");
        id = row.id;
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("rules.duplicate");
        throw caught;
    }
    await logChange(actor, "rule", id, input.id ? "update" : "create", input.matchValue || input.matchType);
    return { id, refiled: await refileAuto(actor) };
}

export async function removeRule(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const [gone] = await db.query<{ match_value: string; match_type: string; }>(
        "DELETE FROM categorization_rule WHERE id = $1::uuid AND shelf_key = $2 RETURNING match_value, match_type",
        id,
        actor.shelf.key
    );
    if (!gone) throw new FinanceRefusal("errors.notFound");
    await logChange(actor, "rule", id, "delete", gone.match_value || gone.match_type);
}

/**
 * Remembers a category somebody picked by hand for every movement like this
 * one: by who when the line names somebody, else by the concept. A typed rule
 * for the same key is never changed by it; clearing a category teaches nothing.
 */
export async function learnRule(db: Queries, shelfKey: string, movement: { concept: string; counterparty: string; }, categoryId: string | null): Promise<void> {
    if (!categoryId) return;
    const key = ruleKeyFor(movement.concept, movement.counterparty);
    if (!key) return;
    await db.execute(
        `INSERT INTO categorization_rule (shelf_key, match_type, match_value, category_id, origin)
         SELECT $1, $2, $3, c.id, 'learned' FROM category c WHERE c.id = $4::uuid AND c.shelf_key = $1
         ON CONFLICT (shelf_key, match_type, match_value, direction, (COALESCE(min_cents, -1)), (COALESCE(max_cents, -1)))
         DO UPDATE SET category_id = EXCLUDED.category_id, updated_at = now()
         WHERE categorization_rule.origin = 'learned'`,
        shelfKey,
        key.matchType,
        key.matchValue,
        categoryId
    );
}

/** How many movements filing again reads at once: the newest ones. */
export const REFILE_LIMIT = 20_000;

/**
 * Files again every movement whose category came from a rule or was never
 * set, under the rules as they are now. A category picked by hand is never
 * touched, and a movement no rule covers keeps what it has. Answers how many
 * movements changed category.
 */
export async function refileAuto(actor: FinanceActor): Promise<number> {
    const db = await financeDb();
    return db.transaction(async (tx) => {
        await tx.execute("SELECT pg_advisory_xact_lock(hashtext($1))", `finance.refile.${actor.shelf.key}`);
        const { rules, builtin } = await loadAutofile(tx, actor.shelf.key);
        const rows = await tx.query<{ id: string; concept: string; counterparty: string; amount_cents: unknown; type: "income" | "expense" | "transfer"; transfer_direction: "in" | "out" | null; category_id: string | null; }>(
            `SELECT id::text AS id, concept, counterparty, amount_cents, type, transfer_direction, category_id::text AS category_id
               FROM movement WHERE shelf_key = $1 AND category_source = 'auto'
              ORDER BY date DESC, id DESC LIMIT ${REFILE_LIMIT}`,
            actor.shelf.key
        );
        const moves = new Map<string, string[]>();
        const hits: (string | null)[] = [];
        for (const row of rows) {
            const found = autoCategory(
                { concept: row.concept, counterparty: row.counterparty, amountCents: cents(row.amount_cents), direction: factsDirection(row.type, row.transfer_direction) },
                rules,
                builtin
            );
            if (!found || found.categoryId === row.category_id) continue;
            moves.set(found.categoryId, [...(moves.get(found.categoryId) ?? []), row.id]);
            hits.push(found.ruleId);
        }
        let changed = 0;
        for (const [categoryId, ids] of moves) {
            changed += cents(
                await tx.execute(
                    "UPDATE movement SET category_id = $3::uuid, updated_at = now() WHERE shelf_key = $1 AND id = ANY($2::uuid[]) AND category_source = 'auto'",
                    actor.shelf.key,
                    ids,
                    categoryId
                )
            );
        }
        await countRuleHits(tx, actor.shelf.key, hits);
        return changed;
    });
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
