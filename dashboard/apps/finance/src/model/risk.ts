/**
 * Risk capital: money put into a venture, money it gave back, and what it is
 * worth now (the latest valuation; with none, what is still in, at cost).
 * Ported from the source app's `lib/risk-capital`. Client-safe.
 */

export const RISK_KINDS = ["invest", "return", "value"] as const;

export interface RiskEntry {
    readonly kind: (typeof RISK_KINDS)[number];
    readonly amountCents: number;
    readonly date: string;
}

export interface VentureSummary {
    readonly investedCents: number;
    readonly returnedCents: number;
    /** The latest valuation, or the net still in at cost when there is none. */
    readonly valueCents: number;
    readonly valuedOn: string | null;
    /** Returned plus value, less invested. */
    readonly gainCents: number;
    /** (returned + value) / invested, to two decimals; null before anything went in. */
    readonly multiple: number | null;
}

export function ventureSummary(entries: readonly RiskEntry[]): VentureSummary {
    let invested = 0;
    let returned = 0;
    let valuation: RiskEntry | null = null;
    for (const entry of entries) {
        if (entry.kind === "invest") invested += entry.amountCents;
        else if (entry.kind === "return") returned += entry.amountCents;
        else if (!valuation || entry.date >= valuation.date) valuation = entry;
    }
    const value = valuation ? valuation.amountCents : Math.max(0, invested - returned);
    return {
        investedCents: invested,
        returnedCents: returned,
        valueCents: value,
        valuedOn: valuation?.date ?? null,
        gainCents: returned + value - invested,
        multiple: invested > 0 ? Math.round(((returned + value) / invested) * 100) / 100 : null
    };
}
