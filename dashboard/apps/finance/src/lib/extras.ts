/**
 * The rest of the Plan: budgets over a group of categories, the wishlist with
 * the prices seen, risk capital, and exceptions to a recurring movement's
 * schedule. Every row is the shelf's; every write checks that what it names
 * is the shelf's too.
 *
 * Server-only.
 */

import { logChange } from "./history";
import { FinanceRefusal } from "./errors";
import { budgetUse } from "../model/plan";
import { cents, day, financeDb } from "./db";
import type { FinanceActor } from "./access";
import { wishState } from "../model/wishlist";
import { spotWishPurchase } from "../model/payments";
import { ventureSummary, type RiskEntry } from "../model/risk";
import type { OccurrenceException } from "../model/exceptions";
import type { GroupBudgetView, VentureView, WishView } from "../model/views";
import type { ExceptionInput, GroupBudgetInput, RiskEntryInput, VentureInput, WishBoughtInput, WishInput, WishPriceInput } from "../model/schemas";

const today = () => new Date().toISOString().slice(0, 10);

async function owned(table: "group_budget" | "wish" | "risk_venture" | "recurring_pattern", id: string, shelf: string): Promise<string> {
    const db = await financeDb();
    // `table` is one of four literals above, never input.
    const [row] = await db.query<{ name: string }>(`SELECT ${table === "recurring_pattern" ? "concept" : "name"} AS name FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, shelf);
    if (!row) throw new FinanceRefusal("errors.notFound");
    return row.name;
}

// Group budgets ------------------------------------------------------------

export async function listGroupBudgets(actor: FinanceActor, now = today()): Promise<GroupBudgetView[]> {
    const db = await financeDb();
    const rows = await db.query<{ id: string; name: string; limit_cents: unknown; currency: string; category_ids: string[] | null; category_names: string[] | null; spent: unknown }>(
        `SELECT g.id::text AS id, g.name, g.limit_cents, g.currency,
                array_agg(c.id::text ORDER BY c.name) FILTER (WHERE c.id IS NOT NULL) AS category_ids,
                array_agg(c.name ORDER BY c.name) FILTER (WHERE c.id IS NOT NULL) AS category_names,
                COALESCE((SELECT SUM(m.amount_cents) FROM movement m JOIN group_budget_category gc2 ON gc2.category_id = m.category_id
                           WHERE gc2.group_budget_id = g.id AND m.shelf_key = g.shelf_key AND m.currency = g.currency AND m.type = 'expense'
                             AND m.refunded = false AND m.date BETWEEN $2::date AND $3::date), 0) AS spent
           FROM group_budget g LEFT JOIN group_budget_category gc ON gc.group_budget_id = g.id LEFT JOIN category c ON c.id = gc.category_id
          WHERE g.shelf_key = $1 GROUP BY g.id ORDER BY g.name LIMIT 200`,
        actor.shelf.key,
        `${now.slice(0, 8)}01`,
        now
    );
    return rows.map((row) => {
        const limit = cents(row.limit_cents);
        const spent = cents(row.spent);
        const use = budgetUse(limit, spent);
        return { id: row.id, name: row.name, limitCents: limit, currency: row.currency.trim(), categoryIds: row.category_ids ?? [], categoryNames: row.category_names ?? [], spentCents: spent, percent: use.percent, status: use.status };
    });
}

export async function saveGroupBudget(actor: FinanceActor, input: GroupBudgetInput): Promise<void> {
    const db = await financeDb();
    const [found] = await db.query<{ count: unknown }>("SELECT count(*) AS count FROM category WHERE shelf_key = $1 AND id = ANY($2::uuid[])", actor.shelf.key, input.categoryIds);
    if (cents(found?.count) !== new Set(input.categoryIds).size) throw new FinanceRefusal("errors.notFound");
    await db.transaction(async (tx) => {
        let id = input.id;
        if (id) {
            const count = cents(await tx.execute("UPDATE group_budget SET name = $3, limit_cents = $4, currency = $5 WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key, input.name, input.limitCents, input.currency));
            if (count === 0) throw new FinanceRefusal("errors.notFound");
            await tx.execute("DELETE FROM group_budget_category WHERE group_budget_id = $1::uuid", id);
        } else {
            const [made] = await tx.query<{ id: string }>("INSERT INTO group_budget (shelf_key, name, limit_cents, currency) VALUES ($1, $2, $3, $4) RETURNING id::text AS id", actor.shelf.key, input.name, input.limitCents, input.currency);
            id = made!.id;
        }
        await tx.execute("INSERT INTO group_budget_category (group_budget_id, category_id) SELECT $1::uuid, unnest($2::uuid[]) ON CONFLICT DO NOTHING", id, input.categoryIds);
    });
    await logChange(actor, "group_budget", input.id ?? null, input.id ? "update" : "create", input.name);
}

// Wishlist -----------------------------------------------------------------

export async function listWishes(actor: FinanceActor): Promise<WishView[]> {
    const db = await financeDb();
    const [wishes, prices] = await Promise.all([
        db.query<{ id: string; name: string; url: string; target_cents: unknown; currency: string; priority: number; note: string; bought_on: unknown; bought_cents: unknown; added_on: unknown }>(
            `SELECT id::text AS id, name, url, target_cents, currency, priority, note, bought_on, bought_cents, created_at::date AS added_on FROM wish
              WHERE shelf_key = $1 ORDER BY bought_on IS NOT NULL, priority, name LIMIT 500`,
            actor.shelf.key
        ),
        db.query<{ wish_id: string; cents: unknown; seen_on: unknown; store: string }>(
            `SELECT p.wish_id::text AS wish_id, p.cents, p.seen_on, p.store FROM wish_price p JOIN wish w ON w.id = p.wish_id
              WHERE w.shelf_key = $1 ORDER BY p.seen_on DESC LIMIT 10000`,
            actor.shelf.key
        )
    ]);
    // Expenses since the oldest wish still to buy, to spot its purchase among them.
    const waiting = wishes.filter((row) => !row.bought_on);
    const since = waiting.map((row) => day(row.added_on)).sort()[0] ?? null;
    const expenses = since
        ? (
              await db.query<{ id: string; date: unknown; concept: string; amount_cents: unknown; currency: string }>(
                  `SELECT id::text AS id, date, concept, amount_cents, currency FROM movement
                    WHERE shelf_key = $1 AND type = 'expense' AND refunded = false AND date >= $2::date ORDER BY date DESC LIMIT 3000`,
                  actor.shelf.key,
                  since
              )
          ).map((row) => ({ id: row.id, date: day(row.date), concept: row.concept, amountCents: cents(row.amount_cents), currency: row.currency.trim() }))
        : [];
    const byWish = new Map<string, { cents: number; seenOn: string; store: string }[]>();
    for (const row of prices) byWish.set(row.wish_id, [...(byWish.get(row.wish_id) ?? []), { cents: cents(row.cents), seenOn: day(row.seen_on), store: row.store }]);
    const spotted = (row: (typeof wishes)[number], priceCents: number | null) => {
        const found = spotWishPurchase({ name: row.name, currency: row.currency.trim(), addedOn: day(row.added_on), priceCents }, expenses);
        return found ? { movementId: found.id, date: found.date, concept: found.concept, amountCents: found.amountCents } : null;
    };
    return wishes.map((row) => {
        const target = row.target_cents === null ? null : cents(row.target_cents);
        const seen = byWish.get(row.id) ?? [];
        const state = wishState(target, seen);
        return {
            id: row.id,
            name: row.name,
            url: row.url,
            targetCents: target,
            currency: row.currency.trim(),
            priority: row.priority as 1 | 2 | 3,
            note: row.note,
            boughtOn: row.bought_on ? day(row.bought_on) : null,
            boughtCents: row.bought_cents === null ? null : cents(row.bought_cents),
            prices: seen.slice(0, 10),
            latestCents: state.latest?.cents ?? null,
            lowestCents: state.lowest?.cents ?? null,
            lowestStore: state.lowest?.store ?? "",
            atTarget: state.atTarget,
            changeBps: state.changeBps,
            spotted: row.bought_on ? null : spotted(row, state.latest?.cents ?? target)
        };
    });
}

export async function saveWish(actor: FinanceActor, input: WishInput): Promise<void> {
    const db = await financeDb();
    if (input.id) {
        const count = cents(
            await db.execute(
                "UPDATE wish SET name = $3, url = $4, target_cents = $5, currency = $6, priority = $7, note = $8 WHERE id = $1::uuid AND shelf_key = $2",
                input.id,
                actor.shelf.key,
                input.name,
                input.url,
                input.targetCents,
                input.currency,
                input.priority,
                input.note
            )
        );
        if (count === 0) throw new FinanceRefusal("errors.notFound");
    } else {
        await db.execute("INSERT INTO wish (shelf_key, name, url, target_cents, currency, priority, note) VALUES ($1, $2, $3, $4, $5, $6, $7)", actor.shelf.key, input.name, input.url, input.targetCents, input.currency, input.priority, input.note);
    }
    await logChange(actor, "wish", input.id ?? null, input.id ? "update" : "create", input.name);
}

export async function addWishPrice(actor: FinanceActor, input: WishPriceInput): Promise<void> {
    await owned("wish", input.wishId, actor.shelf.key);
    const db = await financeDb();
    await db.execute("INSERT INTO wish_price (wish_id, cents, seen_on, store) VALUES ($1::uuid, $2, $3::date, $4)", input.wishId, input.cents, input.seenOn, input.store);
}

/** Marks a wish bought (or not, with `boughtOn` null). */
export async function markWishBought(actor: FinanceActor, input: WishBoughtInput): Promise<void> {
    const name = await owned("wish", input.wishId, actor.shelf.key);
    const db = await financeDb();
    await db.execute("UPDATE wish SET bought_on = $3::date, bought_cents = $4 WHERE id = $1::uuid AND shelf_key = $2", input.wishId, actor.shelf.key, input.boughtOn, input.boughtOn ? input.boughtCents : null);
    await logChange(actor, "wish", input.wishId, "update", name);
}

// Risk capital -------------------------------------------------------------

export async function listVentures(actor: FinanceActor): Promise<VentureView[]> {
    const db = await financeDb();
    const [ventures, entries] = await Promise.all([
        db.query<{ id: string; name: string; currency: string; note: string; closed: boolean }>("SELECT id::text AS id, name, currency, note, closed FROM risk_venture WHERE shelf_key = $1 ORDER BY closed, name LIMIT 500", actor.shelf.key),
        db.query<{ id: string; venture_id: string; kind: RiskEntry["kind"]; amount_cents: unknown; date: unknown }>(
            `SELECT e.id::text AS id, e.venture_id::text AS venture_id, e.kind, e.amount_cents, e.date FROM risk_entry e JOIN risk_venture v ON v.id = e.venture_id
              WHERE v.shelf_key = $1 ORDER BY e.date DESC LIMIT 20000`,
            actor.shelf.key
        )
    ]);
    const byVenture = new Map<string, { id: string; kind: RiskEntry["kind"]; amountCents: number; date: string }[]>();
    for (const row of entries) byVenture.set(row.venture_id, [...(byVenture.get(row.venture_id) ?? []), { id: row.id, kind: row.kind, amountCents: cents(row.amount_cents), date: day(row.date) }]);
    return ventures.map((row) => {
        const list = byVenture.get(row.id) ?? [];
        return { id: row.id, name: row.name, currency: row.currency.trim(), note: row.note, closed: row.closed, entries: list.slice(0, 20), ...ventureSummary(list) };
    });
}

export async function saveVenture(actor: FinanceActor, input: VentureInput): Promise<void> {
    const db = await financeDb();
    if (input.id) {
        const count = cents(await db.execute("UPDATE risk_venture SET name = $3, currency = $4, note = $5, closed = $6 WHERE id = $1::uuid AND shelf_key = $2", input.id, actor.shelf.key, input.name, input.currency, input.note, input.closed));
        if (count === 0) throw new FinanceRefusal("errors.notFound");
    } else {
        await db.execute("INSERT INTO risk_venture (shelf_key, name, currency, note) VALUES ($1, $2, $3, $4)", actor.shelf.key, input.name, input.currency, input.note);
    }
    await logChange(actor, "venture", input.id ?? null, input.id ? "update" : "create", input.name);
}

export async function addRiskEntry(actor: FinanceActor, input: RiskEntryInput): Promise<void> {
    const name = await owned("risk_venture", input.ventureId, actor.shelf.key);
    const db = await financeDb();
    await db.execute("INSERT INTO risk_entry (venture_id, kind, amount_cents, date) VALUES ($1::uuid, $2, $3, $4::date)", input.ventureId, input.kind, input.amountCents, input.date);
    await logChange(actor, "venture", input.ventureId, "update", name);
}

// Removing any of the above ------------------------------------------------

const TABLES = { group: "group_budget", wish: "wish", venture: "risk_venture" } as const;
const ENTITIES = { group: "group_budget", wish: "wish", venture: "venture" } as const;

export async function removeExtra(actor: FinanceActor, kind: keyof typeof TABLES, id: string): Promise<void> {
    const db = await financeDb();
    // `TABLES[kind]` is one of three literals, never input.
    const [gone] = await db.query<{ name: string }>(`DELETE FROM ${TABLES[kind]} WHERE id = $1::uuid AND shelf_key = $2 RETURNING name`, id, actor.shelf.key);
    if (!gone) throw new FinanceRefusal("errors.notFound");
    await logChange(actor, ENTITIES[kind], id, "delete", gone.name);
}

// Exceptions to a recurring schedule ---------------------------------------

/** Every exception of the shelf's confirmed patterns, by pattern. */
export async function readExceptions(actor: FinanceActor): Promise<Map<string, OccurrenceException[]>> {
    const db = await financeDb();
    const rows = await db.query<{ pattern_id: string; occurrence: unknown; action: OccurrenceException["action"]; moved_to: unknown; amount_cents: unknown }>(
        `SELECT e.pattern_id::text AS pattern_id, e.occurrence, e.action, e.moved_to, e.amount_cents FROM recurring_exception e
           JOIN recurring_pattern p ON p.id = e.pattern_id WHERE p.shelf_key = $1 AND p.status = 'confirmed' LIMIT 20000`,
        actor.shelf.key
    );
    const out = new Map<string, OccurrenceException[]>();
    for (const row of rows) {
        const one: OccurrenceException = { occurrence: day(row.occurrence), action: row.action, movedTo: row.moved_to ? day(row.moved_to) : null, amountCents: row.amount_cents === null ? null : cents(row.amount_cents) };
        out.set(row.pattern_id, [...(out.get(row.pattern_id) ?? []), one]);
    }
    return out;
}

export async function saveException(actor: FinanceActor, input: ExceptionInput): Promise<void> {
    const concept = await owned("recurring_pattern", input.patternId, actor.shelf.key);
    const db = await financeDb();
    await db.execute(
        `INSERT INTO recurring_exception (pattern_id, occurrence, action, moved_to, amount_cents) VALUES ($1::uuid, $2::date, $3, $4::date, $5)
         ON CONFLICT (pattern_id, occurrence) DO UPDATE SET action = EXCLUDED.action, moved_to = EXCLUDED.moved_to, amount_cents = EXCLUDED.amount_cents`,
        input.patternId,
        input.occurrence,
        input.action,
        input.action === "move" ? input.movedTo : null,
        input.action === "amount" ? input.amountCents : null
    );
    await logChange(actor, "exception", input.patternId, "update", `${concept}: ${input.occurrence}`);
}

export async function removeException(actor: FinanceActor, patternId: string, occurrence: string): Promise<void> {
    const concept = await owned("recurring_pattern", patternId, actor.shelf.key);
    const db = await financeDb();
    if (cents(await db.execute("DELETE FROM recurring_exception WHERE pattern_id = $1::uuid AND occurrence = $2::date", patternId, occurrence)) === 0) throw new FinanceRefusal("errors.notFound");
    await logChange(actor, "exception", patternId, "delete", `${concept}: ${occurrence}`);
}
