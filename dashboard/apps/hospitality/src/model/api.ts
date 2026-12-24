/**
 * The REST API's rules that do not need a database: what a page of a list
 * is (`take` and an opaque cursor, with a hard cap per list), what each
 * error code answers, how a refusal from the business rules turns into a
 * status, which stock movements a caller may record, and what of a
 * customer a key may read (contact data only with their marketing consent).
 *
 * Versioned by its path (`/api/hospitality/v1/...`): a field is added to v1,
 * never renamed or taken away; anything that would break a caller is v2.
 *
 * Pure.
 */

import { z } from "zod";

/** The version every route of this API answers under. */
export const API_VERSION = "v1";

/** Rows one page carries by default, and the most any page carries. */
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 200;

/** Every error code a caller can meet, and its status. Stable: callers branch on them. */
export const API_ERRORS = {
    unauthorized: 401,
    forbidden: 403,
    not_found: 404,
    conflict: 409,
    refused: 422,
    invalid: 400,
    rate_limited: 429,
    failed: 500
} as const;
export type ApiErrorCode = keyof typeof API_ERRORS;

/**
 * The status of a refusal from the business rules (a `HospitalityRefusal`
 * key): something that does not exist is 404, something that moved since the
 * caller read it is 409, anything else the rules refused is 422.
 */
const CONFLICTS = new Set(["prices.moved", "orders.changed", "orders.closed", "reservations.closed", "reservations.wrongStatus", "reservations.tableBusy", "posImport.done", "posImport.chunk"]);

export function refusalCode(key: string): ApiErrorCode {
    if (/gone$/i.test(key) || key === "stock.noVenue") return "not_found";
    if (CONFLICTS.has(key)) return "conflict";
    return "refused";
}

/** A query string as one value per name (a repeated name keeps its first). */
export function queryOf(url: URL): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of url.searchParams) if (!(name in out)) out[name] = value;
    return out;
}

/** `take` from a query string: a whole number in 1..max, `fallback` when absent. */
export function takeParam(max: number = PAGE_MAX, fallback: number = Math.min(PAGE_DEFAULT, max)) {
    return z.coerce.number().int().min(1).max(max).default(fallback);
}

/** An instant in a query or body: ISO 8601 with its offset or `Z`. */
export const instant = z.string().datetime({ offset: true });

export const uuid = z.string().uuid();

/** A cursor is opaque to the caller: base64url of a small JSON value. */
export function encodeCursor(value: unknown): string {
    return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** The cursor's value checked against `schema`; null when it is not one this API wrote. */
export function decodeCursor<T>(raw: string, schema: z.ZodType<T>): T | null {
    if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
    try {
        const parsed = schema.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** A cursor query field that decodes to `schema`, or fails validation. */
export function cursorParam<T>(schema: z.ZodType<T>) {
    return z
        .string()
        .optional()
        .transform((raw, ctx) => {
            if (raw === undefined || raw === "") return null;
            const value = decodeCursor(raw, schema);
            if (value === null) ctx.addIssue({ code: "custom", message: "cursor" });
            return value;
        });
}

/** A page: its rows, and the cursor of the next one (null on the last). */
export interface Page<T> {
    readonly data: readonly T[];
    readonly nextCursor: string | null;
}

/**
 * The page out of `take + 1` rows read: the extra row only says there is a
 * next page, and the cursor points after the last row handed back.
 */
export function pageOf<R, T>(rows: readonly R[], take: number, view: (row: R) => T, cursor: (row: R) => unknown): Page<T> {
    const kept = rows.slice(0, take);
    const last = kept[kept.length - 1];
    return { data: kept.map(view), nextCursor: rows.length > take && last !== undefined ? encodeCursor(cursor(last)) : null };
}

/** Where a list sorted oldest change first resumes: the last row's time and id. */
export const timeCursor = z.object({ t: instant, i: uuid });
export type TimeCursor = z.infer<typeof timeCursor>;

/** Where a list sorted by name resumes. */
export const nameCursor = z.object({ n: z.string().max(200), i: uuid });

/** The stock movements an integration records, as the stock screen names them. */
export const API_MOVEMENT_KINDS = { purchase: "purchase", adjustment: "adjust", waste: "waste" } as const;
export type ApiMovementKind = keyof typeof API_MOVEMENT_KINDS;

/** The statuses an order can be in. */
export const ORDER_STATUSES = ["open", "billed", "paid", "void", "walkout"] as const;

/** A customer as the list holds them (lib/customers `CustomerRow`). */
export interface CustomerFacts {
    readonly id: string;
    readonly name: string;
    readonly phone: string;
    readonly email: string;
    readonly marketingConsent: boolean;
    readonly consentAt: string | null;
    readonly balance: number | null;
    readonly visits: number;
    readonly spend: number;
    readonly lastVisit: string | null;
}

export type ApiCustomer =
    | { readonly id: string; readonly name: string; readonly marketingConsent: false }
    | {
          readonly id: string;
          readonly name: string;
          readonly marketingConsent: true;
          readonly consentAt: string | null;
          readonly phone: string;
          readonly email: string;
          readonly visits: number;
          readonly spend: number;
          readonly lastVisit: string | null;
          readonly loyaltyBalance: number | null;
      };

/**
 * What a key reads of a customer. Their phone, email and what they spent go
 * to another system only when they said yes to it (the same rule as the
 * customers export); anyone else is their id and name, enough to match a
 * check to them. Notes and allergies never leave through the API: they were
 * given to the venue for the service, not for another system.
 */
export function customerForApi(c: CustomerFacts): ApiCustomer {
    if (!c.marketingConsent) return { id: c.id, name: c.name, marketingConsent: false };
    return {
        id: c.id,
        name: c.name,
        marketingConsent: true,
        consentAt: c.consentAt,
        phone: c.phone,
        email: c.email,
        visits: c.visits,
        spend: c.spend,
        lastVisit: c.lastVisit,
        loyaltyBalance: c.balance
    };
}
