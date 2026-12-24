/**
 * The widget a calculation detected by `detect.ts` is drawn as: one of the
 * views Polar already draws (`visuals.ts`), so a fast answer looks, copies and
 * exports exactly like one the model drew. Every view is checked against the
 * same schema before it is used; one that does not pass is drawn as a figure
 * instead.
 *
 * Pure.
 */

import * as core from "@polaris/core";
import { isTimeZone } from "@/lib/polar/zones";
import type { DetectedIntent } from "@/lib/polar/intents/detect";
import { polarVisualSchema, type PolarVisual } from "@/lib/polar/visuals";

/** Where the exchange rates come from, as the conversion card cites it. */
export const RATES_SOURCE = "Frankfurter (ECB reference rates)";

type Calc = Extract<DetectedIntent, { kind: "calc" }>;

/** The city of an IANA zone, as a label: `America/New_York` is "New York". */
export function zoneLabel(zone: string): string {
    const city = zone.split("/").at(-1) ?? zone;
    return city.replace(/_/g, " ");
}

/** `YYYY-MM-DDTHH:mm` of `at` on the wall clock of `zone`. */
function wallTime(at: number, zone: string): string {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
            timeZone: zone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hourCycle: "h23"
        })
            .formatToParts(at)
            .map((part) => [part.type, part.value])
    );
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function checked(visual: PolarVisual): PolarVisual | null {
    const parsed = polarVisualSchema.safeParse(visual);
    return parsed.success ? parsed.data : null;
}

/** The answer as one figure: what a calculation that fits no card is drawn as. */
function figure(intent: Calc, locale: string): PolarVisual {
    return {
        view: {
            kind: "stats",
            items: [
                {
                    label: intent.expression.slice(0, 120),
                    value: core.formatCalculation(intent.result, locale).slice(0, 40)
                }
            ]
        }
    };
}

export interface CalcViewContext {
    readonly locale: string;
    /** The reader's own zone, shown beside a time asked about elsewhere. */
    readonly timeZone: string;
    readonly now: number;
}

/** The view for a detected calculation. */
export function calcVisual(intent: Calc, context: CalcViewContext): PolarVisual {
    const { result } = intent;
    if (intent.shape === "time" && result.time) {
        const zone = result.time.timeZone;
        const places = [{ label: zoneLabel(zone), zone }];
        if (zone !== context.timeZone && isTimeZone(context.timeZone)) {
            places.push({ label: zoneLabel(context.timeZone), zone: context.timeZone });
        }
        // A time asked for now is drawn ticking; a time converted is pinned.
        const pinned = Math.abs(result.time.at - context.now) > 60_000;
        const view = checked({
            view: { kind: "time", places, ...(pinned ? { at: wallTime(result.time.at, zone) } : {}) }
        });
        if (view) return view;
    }
    if (intent.shape === "conversion" && result.source) {
        const source = result.source;
        const currency = result.currency && source.currency;
        const view = checked(
            currency
                ? {
                      view: {
                          kind: "conversion",
                          type: "currency",
                          from: { value: source.value, unit: source.currency! },
                          to: { value: result.value, unit: result.currency! },
                          rate: source.value === 0 ? undefined : result.value / source.value,
                          source: RATES_SOURCE,
                          asOf: result.ratesDate
                      }
                  }
                : {
                      view: {
                          kind: "conversion",
                          type: "unit",
                          from: { value: source.value, unit: source.unit ?? "" },
                          to: { value: result.value, unit: result.unit ?? "" }
                      }
                  }
        );
        if (view) return view;
    }
    return figure(intent, context.locale);
}
