/**
 * The change history of a shelf's books: who added, changed or removed which
 * record, and when. Ported from the source app's `ChangeHistory`. A line keeps
 * the record's name as it was, so it still reads once the record is gone.
 * Writing a line never fails the change it describes: a failure is logged.
 *
 * Server-only.
 */

import { financeDb } from "./db";
import { host } from "@polaris/app-host";
import type { FinanceActor } from "./access";
import type { HistoryView } from "../model/views";

export const HISTORY_ENTITIES = ["movement", "account", "category", "subscription", "budget", "group_budget", "debt", "goal", "wish", "venture", "charge", "exception", "calendar", "snapshot", "pending", "payment_group", "provider", "installment", "method", "recurring", "rule", "bank_app", "invoice", "invoice_batch"] as const;
export type HistoryEntity = (typeof HISTORY_ENTITIES)[number];
export type HistoryAction = "create" | "update" | "delete";

const PAGE = 50;

export async function logChange(actor: FinanceActor, entity: HistoryEntity, entityId: string | null, action: HistoryAction, summary: string): Promise<void> {
    try {
        const db = await financeDb();
        await db.execute("INSERT INTO change_log (shelf_key, actor_id, entity, entity_id, action, summary) VALUES ($1, $2::uuid, $3, $4::uuid, $5, $6)", actor.shelf.key, actor.user.id, entity, entityId, action, summary.slice(0, 200));
    } catch (caught) {
        console.error("polaris: finance could not write a history line:", caught);
    }
}

/** The newest lines first, `PAGE` at a time; `before` is the last line's time and id from the previous page. */
export async function readHistory(actor: FinanceActor, before: { at: string; id: string } | null): Promise<HistoryView> {
    const db = await financeDb();
    const rows = await db.query<{ id: string; at: Date | string; at_raw: string; actor_id: string | null; entity: HistoryEntity; entity_id: string | null; action: HistoryAction; summary: string }>(
        `SELECT id::text AS id, at, at::text AS at_raw, actor_id::text AS actor_id, entity, entity_id::text AS entity_id, action, summary FROM change_log
          WHERE shelf_key = $1 AND ($2::timestamptz IS NULL OR (at, id) < ($2::timestamptz, $3::uuid))
          ORDER BY at DESC, id DESC LIMIT ${PAGE + 1}`,
        actor.shelf.key,
        before?.at ?? null,
        before?.id ?? null
    );
    const page = rows.slice(0, PAGE);
    const people = [...new Set(page.map((row) => row.actor_id).filter((id): id is string => Boolean(id)))];
    const names = new Map<string, string>();
    if (people.length) {
        const found = await host.calendarHost.peopleByIds(people).catch(() => []);
        for (const one of found) names.set(one.id, one.name || one.username || "");
    }
    const at = (value: Date | string) => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());
    return {
        rows: page.map((row) => ({ id: row.id, at: at(row.at), actorName: row.actor_id ? (names.get(row.actor_id) ?? "") : "", entity: row.entity, entityId: row.entity_id, action: row.action, summary: row.summary })),
        // The cursor is Postgres's own text for the time, microseconds and all, so no line is skipped or repeated.
        next: rows.length > PAGE ? { at: page.at(-1)!.at_raw, id: page.at(-1)!.id } : null
    };
}

const NAME_COLUMNS = { account: "name", category: "name", subscription: "name", movement: "concept", debt: "name", savings_goal: "name" } as const;

/** A record's name before it is removed, so its history line still says what it was; "" when it is not there. */
export async function nameOf(table: keyof typeof NAME_COLUMNS, id: string, shelf: string): Promise<string> {
    const db = await financeDb();
    // `table` and its column are literals from the map above, never input.
    const [row] = await db.query<{ name: string }>(`SELECT ${NAME_COLUMNS[table]} AS name FROM ${table} WHERE id = $1::uuid AND shelf_key = $2`, id, shelf).catch(() => []);
    return row?.name ?? "";
}
