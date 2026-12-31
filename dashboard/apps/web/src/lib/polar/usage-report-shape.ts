/**
 * The shape of Polar's usage report and the periods it can span, apart from the
 * queries that fill it so the Usage page can import them: a client component
 * that reaches `usage-report.ts` pulls the database client into the browser
 * bundle and fails the production build.
 *
 * Client-safe.
 */

import type { Payer } from "@/lib/polar/shared";

export const POLAR_USAGE_RANGES = ["24h", "7d", "30d", "90d"] as const;
export type PolarUsageRange = (typeof POLAR_USAGE_RANGES)[number];

export interface PolarUsageTotals {
    answers: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    /** The priced answers' cost; `unpriced` counts the answers left out. */
    costUsd: number;
    unpriced: number;
}

export interface PolarUsageDay {
    /** The bucket's start, UTC, in milliseconds: a day, or an hour for "24h". */
    t: number;
    answers: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
}

export interface PolarUsageModel extends PolarUsageTotals {
    provider: string;
    model: string;
    payer: Payer;
}

export interface PolarUsageChat {
    threadId: string;
    /** Null for a chat since deleted: what it spent still counts. */
    title: string | null;
    answers: number;
    tokens: number;
    costUsd: number;
}

/** How fast one model answered: p50 and p95 to the first token and to the end, in ms. */
export interface PolarModelLatency {
    provider: string;
    model: string;
    /** The answers that were timed; the rest predate timing or were not streamed. */
    timed: number;
    firstTokenP50: number | null;
    firstTokenP95: number | null;
    answerP50: number | null;
    answerP95: number | null;
}

export interface PolarUsageReport {
    range: PolarUsageRange;
    from: number;
    to: number;
    totals: PolarUsageTotals;
    days: PolarUsageDay[];
    models: PolarUsageModel[];
    chats: PolarUsageChat[];
    /** Per model, busiest first; only answers that were timed. */
    latency: PolarModelLatency[];
    /** "hour" for the 24-hour window, "day" otherwise; absent on a report
     *  kept from before hours existed, which is days. */
    bucket?: "hour" | "day";
    /** The gateway breakdowns (`usage-insights.ts`); absent on a report kept
     *  from before they existed. */
    insights?: PolarUsageInsights;
    /** Absent on the deployment's report and on one kept from before. */
    extras?: PolarUsageExtras;
}

/** One provider's or one key's share of a period. */
export interface PolarUsageSlice {
    answers: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    costUsd: number;
    /** Mean time to the end of an answer over the timed ones, ms. */
    avgAnswerMs: number | null;
}

export interface PolarUsageProviderSlice extends PolarUsageSlice {
    provider: string;
    /** Calls to this provider that were refused and answered by another
     *  step instead (`PolarUsage.fellBackFrom`). */
    failures: number;
    /** answers / (answers + failures); null when there were neither. */
    successRate: number | null;
}

export interface PolarUsageKeySlice extends PolarUsageSlice {
    keyId: string;
    provider: string;
    /** The key's name; null for a key since removed, or one that is not the
     *  reader's to name (another person's, on the deployment's report). */
    name: string | null;
    /** Whose key it is: the reader's own, the deployment's, or another
     *  person's (deployment report only). */
    owner: "own" | "instance" | "other";
}

export interface PolarUsagePerson {
    userId: string;
    name: string | null;
    answers: number;
    tokens: number;
    costUsd: number;
}

export interface PolarUsageInsights {
    /** Answers plus the refusals that were answered elsewhere. */
    attempts: number;
    failures: number;
    /** answers / attempts; null with nothing in the period. */
    successRate: number | null;
    /** Answers served from the gateway's response cache. */
    cacheHits: number;
    avgAnswerMs: number | null;
    providers: PolarUsageProviderSlice[];
    keys: PolarUsageKeySlice[];
    /** The deployment report only: who spent the most. */
    people?: PolarUsagePerson[];
}

/** Work grouped by where it was: a Polar project's chats, or a repository's
 *  Code sessions. A null name is work filed nowhere. */
export interface PolarUsagePlace {
    id: string;
    kind: "project" | "repository";
    name: string | null;
    answers: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
}

export interface PolarUsageExtras {
    /** The same length of time just before the period. */
    previous: {
        answers: number;
        inputTokens: number;
        outputTokens: number;
        cachedTokens: number;
        costUsd: number;
    };
    places: PolarUsagePlace[];
}
