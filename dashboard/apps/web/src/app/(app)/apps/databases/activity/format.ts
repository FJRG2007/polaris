/** How the Activity screen prints a number. Fixed "en-US" digits, like the live
 *  panel beside it: one row in another notation would read as another unit. */

export const dash = "-";

export function count(value: number | null): string {
    if (value === null) return dash;
    return Math.round(value).toLocaleString("en-US");
}

/** A rate per second: one decimal while it is small, whole once it is not. */
export function rate(value: number | null): string {
    if (value === null) return dash;
    if (value === 0) return "0";
    if (value < 0.1) return "<0.1";
    return value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString("en-US");
}

export function millis(value: number | null): string {
    if (value === null) return dash;
    if (value >= 1000) return `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}s`;
    return `${value < 10 ? value.toFixed(2) : value < 100 ? value.toFixed(1) : Math.round(value)}ms`;
}

export function percent(value: number | null): string {
    return value === null ? dash : `${value.toFixed(value >= 99.95 || value === 0 ? 0 : 1)}%`;
}

const STAMP = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function stamp(iso: string | null): string {
    if (!iso) return dash;
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? dash : STAMP.format(date);
}

/** The newest of the given moments, for "last vacuumed" whichever kind ran. */
export function newest(...moments: (string | null)[]): string | null {
    let best: string | null = null;
    for (const moment of moments) {
        if (moment && (best === null || moment > best)) best = moment;
    }
    return best;
}
