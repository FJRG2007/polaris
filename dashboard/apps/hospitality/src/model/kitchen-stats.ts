/**
 * What the kitchen and the pass read at a glance besides the tickets: how many
 * of each dish are being made right now (Numier's "platos en preparación"),
 * how long the station has been taking, and which tickets are running behind
 * what their dishes usually take (Agora's prioritising by preparation time).
 *
 * Prep time is the time from a line being sent to its bump. The usual time of
 * a dish is the median of its recent bumps, not the mean, so one ticket bumped
 * an hour late because nobody touched the screen does not move it; a bump more
 * than `LONGEST_PREP_MS` after its send is left out altogether for the same
 * reason.
 *
 * Pure, so the numbers on the screen are asserted in a test.
 */

/** How far back the usual times look: one service, roughly. */
export const PACE_WINDOW_MS = 12 * 3_600_000;

/** The "now" figure: what the station took over the last hour. */
export const LIVE_WINDOW_MS = 3_600_000;

/** A bump later than this after its send was forgotten, not cooked. */
export const LONGEST_PREP_MS = 3 * 3_600_000;

/** Dishes listed on the prep-time panel at most. */
export const MOST_DISHES = 30;

/** A dish needs this many bumps before its usual time means anything. */
const FEWEST_SAMPLES = 2;

/** One dish however it was typed: case and spacing do not make two. */
export function dishKey(name: string): string {
    return name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

export interface PendingLine {
    readonly name: string;
    readonly quantity: number;
}

export interface DishTotal {
    readonly name: string;
    readonly quantity: number;
    /** On how many tickets it appears. */
    readonly tickets: number;
}

/** The same dish summed across every ticket on screen, most first. Names match ignoring case and spacing. */
export function pendingTotals(tickets: ReadonlyArray<{ readonly lines: readonly PendingLine[] }>): DishTotal[] {
    const totals = new Map<string, { name: string; quantity: number; tickets: number }>();
    for (const ticket of tickets) {
        const seen = new Set<string>();
        for (const line of ticket.lines) {
            const key = dishKey(line.name);
            if (!key) continue;
            const entry = totals.get(key) ?? { name: line.name.trim(), quantity: 0, tickets: 0 };
            entry.quantity += line.quantity;
            if (!seen.has(key)) entry.tickets += 1;
            seen.add(key);
            totals.set(key, entry);
        }
    }
    return [...totals.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
}

export interface TimedLine {
    readonly name: string;
    readonly sentAt: Date;
    readonly readyAt: Date;
}

export interface PrepTime {
    readonly name: string;
    /** Usual minutes from send to bump (median), rounded up to a whole minute. */
    readonly minutes: number;
    readonly count: number;
}

export interface KitchenPace {
    /** Median minutes of what was bumped in the last hour; null with nothing bumped. */
    readonly liveMinutes: number | null;
    readonly liveCount: number;
    /** Per dish over the window, most often made first. */
    readonly dishes: PrepTime[];
}

function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const minutesOf = (ms: number) => Math.max(1, Math.ceil(ms / 60_000));

/** The station's pace from its recent bumps. */
export function kitchenPace(rows: readonly TimedLine[], now: number): KitchenPace {
    const byDish = new Map<string, { name: string; spans: number[] }>();
    const live: number[] = [];
    for (const row of rows) {
        const span = row.readyAt.getTime() - row.sentAt.getTime();
        if (!(span >= 0 && span <= LONGEST_PREP_MS)) continue;
        if (now - row.readyAt.getTime() > PACE_WINDOW_MS) continue;
        if (now - row.readyAt.getTime() <= LIVE_WINDOW_MS) live.push(span);
        const key = dishKey(row.name);
        if (!key) continue;
        const entry = byDish.get(key) ?? { name: row.name.trim(), spans: [] };
        entry.spans.push(span);
        byDish.set(key, entry);
    }
    const dishes = [...byDish.values()]
        .filter((d) => d.spans.length >= FEWEST_SAMPLES)
        .map((d) => ({ name: d.name, minutes: minutesOf(median(d.spans)), count: d.spans.length }))
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .slice(0, MOST_DISHES);
    return { liveMinutes: live.length ? minutesOf(median(live)) : null, liveCount: live.length, dishes };
}

/** What a ticket should take: its slowest dish's usual time; null when none of its dishes has one. */
export function expectedMinutes(names: readonly string[], pace: KitchenPace | null): number | null {
    if (!pace) return null;
    const usual = new Map(pace.dishes.map((d) => [dishKey(d.name), d.minutes]));
    let most: number | null = null;
    for (const name of names) {
        const minutes = usual.get(dishKey(name));
        if (minutes !== undefined && (most === null || minutes > most)) most = minutes;
    }
    return most;
}

/**
 * Running behind: waited half as long again as its slowest dish usually takes,
 * and at least three minutes over, so a two-minute caña is not "late" at three.
 */
export function runningLate(waited: number, expected: number | null): boolean {
    return expected !== null && waited >= expected * 1.5 && waited >= expected + 3;
}
