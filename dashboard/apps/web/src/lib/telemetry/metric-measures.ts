import { formatBytes } from "@polaris/core";

/** What can be asked of a metric, for the screen and the server alike. */

export type MetricKind = "gauge" | "sum" | "histogram";

/** What can be asked of each kind, the first being what a chart opens on. */
export const MEASURES = {
    gauge: ["avg", "max", "min", "sum"],
    sum: ["rate", "total"],
    histogram: ["p95", "p50", "p99", "avg", "rate", "total"]
} as const satisfies Readonly<Record<MetricKind, readonly string[]>>;
export type Measure = (typeof MEASURES)[MetricKind][number];

/** The unit a measure is read in: how often something happened is not in milliseconds. */
export function measureUnit(kind: MetricKind, measure: Measure, unit: string): string {
    const counting = kind === "histogram" && (measure === "rate" || measure === "total");
    const of = counting ? "" : unit.replace(/^\{.*\}$|^1$/, "");
    return measure === "rate" ? `${of}/s` : of;
}

/** A measured value in words: a time as a time, bytes as bytes, the rest as a number. */
export function formatMeasure(value: number, unit: string, locale: string): string {
    const per = unit.endsWith("/s") ? "/s" : "";
    const of = per ? unit.slice(0, -2) : unit;
    const number = (much: number) =>
        new Intl.NumberFormat(locale, { notation: "compact", maximumSignificantDigits: 3 }).format(much);
    const ms = { s: 1000, ms: 1, us: 0.001, ns: 0.000001 }[of];
    if (ms !== undefined) {
        const time = value * ms;
        const said =
            Math.abs(time) >= 1000
                ? `${number(time / 1000)} s`
                : Math.abs(time) >= 1 || time === 0
                  ? `${number(time)} ms`
                  : `${number(time * 1000)} us`;
        return `${said}${per}`;
    }
    if (of === "By") return `${value < 0 ? "-" : ""}${formatBytes(Math.round(Math.abs(value)))}${per}`;
    return of && of !== "%" ? `${number(value)} ${of}${per}` : `${number(value)}${of}${per}`;
}
