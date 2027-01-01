/**
 * What a screen hands Polar about something that went wrong, short enough to be quoted
 * in the composer, where whoever asks reads it before it is sent.
 */

import { SELECTION_QUOTE_MAX } from "@/lib/polar/shared";
import type { VisitDimension, VisitFilter, VisitOverview, VisitRow } from "@polaris/core";

/** The end of a log: what a failure says is in its last lines. */
export function logTail(log: string, max = SELECTION_QUOTE_MAX): string {
    const text = log.trimEnd();
    if (text.length <= max) return text;
    const cut = text.slice(-max);
    const line = cut.indexOf("\n");
    return line === -1 ? cut : cut.slice(line + 1);
}

export interface ErrorFacts {
    readonly title: string;
    readonly culprit: string;
    readonly release?: string | null;
    readonly environment?: string | null;
    readonly frames: readonly {
        readonly file: string;
        readonly line: number | null;
        readonly function: string;
        readonly context: string | null;
    }[];
}

/** An error as text: what it was, where, and the last calls, newest first. Never the
 *  request or its headers, which can hold what signed somebody in. */
export function errorExcerpt(facts: ErrorFacts): string {
    return [
        facts.title,
        facts.culprit,
        [facts.release, facts.environment].filter(Boolean).join(", "),
        ...facts.frames
            .slice(-15)
            .reverse()
            .map((frame) => {
                const at = `  at ${frame.function || "<anonymous>"} (${frame.file}:${frame.line ?? "?"})`;
                const code = frame.context?.trim().slice(0, 200);
                return code ? `${at}\n     ${code}` : at;
            })
    ]
        .filter(Boolean)
        .join("\n")
        .slice(0, SELECTION_QUOTE_MAX);
}

export interface TrafficFacts {
    readonly site: string;
    readonly range: string;
    readonly filters: readonly VisitFilter[];
    readonly overview: VisitOverview;
    readonly previous: {
        readonly visitors: number;
        readonly views: number;
        readonly bounceRate: number | null;
        readonly avgVisitSec: number | null;
    } | null;
    readonly breakdowns: Partial<Record<VisitDimension, readonly VisitRow[]>>;
}

/** What visitors came for and from. Their addresses are never part of it. */
const TRAFFIC_LISTS = [
    "path",
    "entry",
    "channel",
    "referrer",
    "campaign",
    "country",
    "device",
    "browser",
    "event"
] as const satisfies readonly VisitDimension[];

/** Filters that name one visitor: said to be on, never with whom. */
const WHO: ReadonlySet<VisitFilter["dimension"]> = new Set(["ip", "distinctId"]);

const share = (value: number | null) => (value === null ? "?" : `${Math.round(value * 100)}%`);

const totals = (of: Pick<VisitOverview, "visitors" | "views" | "bounceRate" | "avgVisitSec">) =>
    `visitors ${of.visitors}, views ${of.views}, bounce ${share(of.bounceRate)}, visit ${of.avgVisitSec ?? "?"} s`;

/** A site's traffic as text: its totals beside the ones before, and what leads each list. */
export function trafficExcerpt(facts: TrafficFacts): string {
    const lines = [
        `${facts.site}, ${facts.range}`,
        facts.filters
            .map(
                (one) =>
                    `${one.dimension} ${one.negate ? "not " : ""}${one.contains ? "containing" : "="} ${
                        WHO.has(one.dimension) ? "(left out)" : one.value
                    }`
            )
            .join(", "),
        `Now: ${totals(facts.overview)}`,
        facts.previous ? `Before: ${totals(facts.previous)}` : "",
        ...TRAFFIC_LISTS.map((list) => {
            const rows = facts.breakdowns[list]?.slice(0, 5) ?? [];
            return rows.length === 0
                ? ""
                : `${list}: ${rows.map((row) => `${row.key.slice(0, 120)} (${row.visitors})`).join("; ")}`;
        })
    ].filter(Boolean);
    // Whole lines only: a list cut in the middle reads as a shorter list.
    while (lines.length > 1 && lines.join("\n").length > SELECTION_QUOTE_MAX) lines.pop();
    return lines.join("\n").slice(0, SELECTION_QUOTE_MAX);
}
