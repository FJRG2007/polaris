/**
 * A shelf's settings - personal or business, its currency - and a business's
 * cost centres (a venue, a department, a project). A shelf with no settings
 * row reads as its default, so a fresh install needs no setup step.
 *
 * Server-only.
 */

import { cents, financeDb } from "./db";
import { FinanceRefusal } from "./errors";
import type { FinanceActor } from "./access";
import type { SettingsInput } from "../model/schemas";
import { defaultMode, type FinanceMode } from "../model/shelf";
import type { CostCenterView, SettingsView } from "../model/views";

/** Whether a database error is a unique index refusing a second row with the same key. */
export function isUniqueViolation(caught: unknown): boolean {
    const text = caught instanceof Error ? `${caught.message} ${JSON.stringify((caught as { meta?: unknown }).meta ?? "")}` : "";
    return /23505|unique constraint|duplicate key/i.test(text);
}

export async function shelfSettings(actor: FinanceActor): Promise<{ mode: FinanceMode; currency: string }> {
    const db = await financeDb();
    const [row] = await db.query<{ mode: FinanceMode; currency: string }>("SELECT mode, currency FROM settings WHERE shelf_key = $1", actor.shelf.key);
    if (actor.shelf.orgId) return { mode: "business", currency: row?.currency ?? "EUR" };
    return { mode: row?.mode ?? defaultMode(actor.shelf), currency: row?.currency ?? "EUR" };
}

export async function readSettings(actor: FinanceActor): Promise<SettingsView> {
    const db = await financeDb();
    const [settings, centers] = await Promise.all([
        shelfSettings(actor),
        db.query<{ id: string; name: string; code: string }>(
            "SELECT id::text AS id, name, code FROM cost_center WHERE shelf_key = $1 AND archived = false ORDER BY lower(name) LIMIT 500",
            actor.shelf.key
        )
    ]);
    return {
        ...settings,
        modeLocked: actor.shelf.orgId !== null,
        orgName: actor.shelf.orgName,
        costCenters: centers.map((row): CostCenterView => ({ id: row.id, name: row.name, code: row.code })),
        can: actor.can
    };
}

export async function saveSettings(actor: FinanceActor, input: SettingsInput): Promise<void> {
    // An organization's books are a business whatever is sent.
    const mode = actor.shelf.orgId ? "business" : input.mode;
    const db = await financeDb();
    await db.execute(
        `INSERT INTO settings (shelf_key, mode, currency) VALUES ($1, $2, $3)
         ON CONFLICT (shelf_key) DO UPDATE SET mode = EXCLUDED.mode, currency = EXCLUDED.currency, updated_at = now()`,
        actor.shelf.key,
        mode,
        input.currency
    );
}

export async function saveCostCenter(actor: FinanceActor, input: { id?: string; name: string; code: string }): Promise<string> {
    const db = await financeDb();
    try {
        if (input.id) {
            const [row] = await db.query<{ id: string }>(
                "UPDATE cost_center SET name = $3, code = $4 WHERE id = $1::uuid AND shelf_key = $2 RETURNING id::text AS id",
                input.id,
                actor.shelf.key,
                input.name,
                input.code
            );
            if (!row) throw new FinanceRefusal("errors.notFound");
            return row.id;
        }
        const [row] = await db.query<{ id: string }>(
            "INSERT INTO cost_center (shelf_key, name, code) VALUES ($1, $2, $3) RETURNING id::text AS id",
            actor.shelf.key,
            input.name,
            input.code
        );
        return row!.id;
    } catch (caught) {
        if (isUniqueViolation(caught)) throw new FinanceRefusal("errors.duplicateName");
        throw caught;
    }
}

/** Archived, never erased: movements keep naming the centre they were booked to. */
export async function archiveCostCenter(actor: FinanceActor, id: string): Promise<void> {
    const db = await financeDb();
    const count = cents(await db.execute("UPDATE cost_center SET archived = true WHERE id = $1::uuid AND shelf_key = $2", id, actor.shelf.key));
    if (count === 0) throw new FinanceRefusal("errors.notFound");
}
