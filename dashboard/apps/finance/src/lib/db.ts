/**
 * Finance's own tables, in the schema its migrations made (`app_finance`).
 *
 * The host pins the search path to that schema and binds every parameter;
 * nothing here builds SQL from a value. Postgres hands `bigint` back as a
 * BigInt and `date` as a Date, so rows are read through `cents` and `day`.
 *
 * Server-only.
 */

import { host } from "@polaris/app-host";

export type FinanceDb = Awaited<ReturnType<typeof host.appData.openAppDatabase>>;

export function financeDb(): Promise<FinanceDb> {
    return host.appData.openAppDatabase("finance");
}

/** A money column as a safe integer of cents. */
export function cents(value: unknown): number {
    if (typeof value === "bigint") return Number(value);
    if (typeof value === "number") return Math.trunc(value);
    // A SUM over bigint is numeric, which arrives as a decimal object or a string.
    if (value !== null && value !== undefined) {
        const parsed = Number(String(value));
        if (Number.isFinite(parsed)) return Math.trunc(parsed);
    }
    return 0;
}

/** A `date` column as "YYYY-MM-DD", read in UTC as Postgres wrote it. */
export function day(value: unknown): string {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return typeof value === "string" ? value.slice(0, 10) : "";
}
