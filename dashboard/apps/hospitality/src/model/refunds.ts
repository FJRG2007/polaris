/**
 * Money given back on a paid check. What can be given back is what was paid,
 * per method, less what was already given back with it: a card refund never
 * comes out of a check paid in cash, and nothing is refunded twice. A line is
 * given back once. Reopening a check gives back all that is left, method by
 * method, so the Z sees exactly the money that went back.
 *
 * Pure, in cents.
 */

export const REFUND_METHODS = ["cash", "card", "bizum", "other", "account"] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];

export interface PaidPart {
    readonly method: string;
    readonly amount: number;
    readonly rounding?: number;
    readonly accountId?: string | null;
}

export interface GivenBack {
    readonly method: string;
    readonly amount: number;
    readonly lineIds?: readonly string[];
    readonly accountId?: string | null;
}

/** Per method (and tab), what is still there to give back. */
export function refundable(payments: readonly PaidPart[], refunds: readonly GivenBack[]): Array<{ method: string; accountId: string | null; amount: number }> {
    const key = (method: string, accountId: string | null | undefined) => `${method}:${method === "account" ? (accountId ?? "") : ""}`;
    const rows = new Map<string, { method: string; accountId: string | null; amount: number }>();
    for (const p of payments) {
        const k = key(p.method, p.accountId);
        const row = rows.get(k) ?? { method: p.method, accountId: p.method === "account" ? (p.accountId ?? null) : null, amount: 0 };
        // Cash rounding settled the check: what the drawer took is the amount alone.
        row.amount += p.amount;
        rows.set(k, row);
    }
    for (const r of refunds) {
        const row = rows.get(key(r.method, r.accountId));
        if (row) row.amount -= r.amount;
    }
    return [...rows.values()].filter((r) => r.amount > 0);
}

/** Lines already given back on a check. */
export function refundedLines(refunds: readonly GivenBack[]): Set<string> {
    return new Set(refunds.flatMap((r) => r.lineIds ?? []));
}

/** Why a refund cannot be given, or null when it can. */
export function refundProblem(input: {
    method: string;
    accountId: string | null;
    amount: number;
    lineIds: readonly string[];
    /** The check's lines with their totals (void lines are not there). */
    lines: ReadonlyArray<{ id: string; total: number }>;
    payments: readonly PaidPart[];
    refunds: readonly GivenBack[];
}): "refund.tooMuch" | "refund.lineGone" | "refund.lineTwice" | null {
    const left = refundable(input.payments, input.refunds).find((r) => r.method === input.method && (r.method !== "account" || r.accountId === input.accountId));
    if (!left || input.amount > left.amount) return "refund.tooMuch";
    if (input.lineIds.length === 0) return null;
    const byId = new Map(input.lines.map((l) => [l.id, l.total]));
    if (input.lineIds.some((id) => !byId.has(id))) return "refund.lineGone";
    const done = refundedLines(input.refunds);
    if (input.lineIds.some((id) => done.has(id))) return "refund.lineTwice";
    const worth = input.lineIds.reduce((s, id) => s + (byId.get(id) ?? 0), 0);
    return input.amount > worth ? "refund.tooMuch" : null;
}
