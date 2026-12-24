/**
 * What-if scenarios, as in the source app: income or spending a person adds
 * to see how the next 90 days would look, kept only in this browser tab and
 * never stored. Each entry is once or on a cycle, from a day to an optional
 * end, expanded with the same cycle math as subscriptions and laid over the
 * real forecast. Bounded, since it comes from the browser. Client-safe.
 */

import { z } from "zod";
import { MAX_CENTS } from "./money";
import type { Forecast, ForecastDay } from "./plan";
import { CYCLES, occurrencesBetween } from "./cycle";

export const SCENARIO_FREQUENCIES = ["once", ...CYCLES] as const;
const MAX_ENTRIES = 50;
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const scenarioEntryInput = z
    .object({
        id: z.string().min(1).max(64),
        label: z.string().trim().max(80).default(""),
        direction: z.enum(["in", "out"]),
        amountCents: z.number().int().positive().max(MAX_CENTS),
        frequency: z.enum(SCENARIO_FREQUENCIES),
        start: isoDay,
        end: isoDay.nullable().default(null)
    })
    .refine((entry) => entry.end === null || entry.end >= entry.start, { path: ["end"] });
export type ScenarioEntry = z.infer<typeof scenarioEntryInput>;
export const scenarioInput = z.array(scenarioEntryInput).max(MAX_ENTRIES);

/** Stored entries read back, or none when they no longer parse: a scenario never breaks the screen. */
export function readScenario(raw: string | null): ScenarioEntry[] {
    if (!raw) return [];
    try {
        const parsed = scenarioInput.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : [];
    } catch {
        return [];
    }
}

/** Each entry's signed amount on every day it falls between `from` and `to`. */
export function scenarioFlows(entries: readonly ScenarioEntry[], from: string, to: string): { date: string; cents: number }[] {
    return entries.flatMap((entry) => {
        const cents = entry.direction === "in" ? entry.amountCents : -entry.amountCents;
        const last = entry.end && entry.end < to ? entry.end : to;
        const days = entry.frequency === "once" ? (entry.start >= from && entry.start <= to ? [entry.start] : []) : occurrencesBetween(entry.start, entry.frequency, entry.start > from ? entry.start : from, last, 400);
        return days.map((date) => ({ date, cents }));
    });
}

/** The forecast with the scenario's flows laid over it, its lowest and last day worked out again. */
export function withScenario(forecast: Pick<Forecast, "days">, entries: readonly ScenarioEntry[]): Pick<Forecast, "days" | "lowest" | "end"> {
    const days = forecast.days;
    if (days.length === 0) return { days, lowest: { date: "", balanceCents: 0 }, end: { date: "", balanceCents: 0 } };
    const byDay = new Map<string, number>();
    for (const flow of scenarioFlows(entries, days[0]!.date, days.at(-1)!.date)) byDay.set(flow.date, (byDay.get(flow.date) ?? 0) + flow.cents);
    let added = 0;
    const shifted: ForecastDay[] = days.map((day) => {
        added += byDay.get(day.date) ?? 0;
        return { date: day.date, balanceCents: day.balanceCents + added };
    });
    const lowest = shifted.reduce((low, one) => (one.balanceCents < low.balanceCents ? one : low), shifted[0]!);
    return { days: shifted, lowest, end: shifted.at(-1)! };
}
