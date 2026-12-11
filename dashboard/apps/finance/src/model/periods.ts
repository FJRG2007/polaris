/**
 * Periods for the charts and the report: a month ("2026-12"), a quarter
 * ("2026-Q4") or a year ("2026"), with the days each one covers. Client-safe.
 */

export const GRANULARITIES = ["month", "quarter", "year"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

/** How many periods a chart shows for each granularity. */
export const PERIOD_COUNT: Record<Granularity, number> = { month: 12, quarter: 8, year: 5 };

const pad = (value: number) => String(value).padStart(2, "0");

/** The period `date` ("YYYY-MM-DD") falls in. */
export function periodKey(date: string, granularity: Granularity): string {
    const year = date.slice(0, 4);
    const month = Number(date.slice(5, 7));
    if (granularity === "year") return year;
    if (granularity === "quarter") return `${year}-Q${Math.ceil(month / 3)}`;
    return `${year}-${pad(month)}`;
}

/** The first and last day of a period key. */
export function periodBounds(key: string): { from: string; to: string } {
    const year = Number(key.slice(0, 4));
    const quarter = /^\d{4}-Q([1-4])$/.exec(key);
    const [firstMonth, months] = quarter ? [(Number(quarter[1]) - 1) * 3 + 1, 3] : key.length === 4 ? [1, 12] : [Number(key.slice(5, 7)), 1];
    const last = new Date(Date.UTC(year, firstMonth - 1 + months, 0)).getUTCDate();
    const lastMonth = firstMonth + months - 1;
    return { from: `${year}-${pad(firstMonth)}-01`, to: `${year}-${pad(lastMonth)}-${pad(last)}` };
}

/** The `count` periods up to and including today's, oldest first. */
export function recentPeriods(today: string, granularity: Granularity, count = PERIOD_COUNT[granularity]): string[] {
    const keys: string[] = [];
    let cursor = periodBounds(periodKey(today, granularity)).from;
    for (let index = 0; index < count; index++) {
        const key = periodKey(cursor, granularity);
        keys.unshift(key);
        const [y, m] = cursor.split("-").map(Number) as [number, number];
        const back = granularity === "year" ? 12 : granularity === "quarter" ? 3 : 1;
        const previous = new Date(Date.UTC(y, m - 1 - back, 1));
        cursor = previous.toISOString().slice(0, 10);
    }
    return keys;
}
