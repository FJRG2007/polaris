/**
 * Telling somebody looking for a colleague from somebody walking the directory.
 *
 * Pure, so the rule can be read and tested on its own: given what one account
 * (or one address) looked up recently and whether each found anybody, how
 * suspicious is it. The guard (`lookup-guard.ts`) keeps the history and acts on
 * the answer.
 *
 * Three shapes give a sweep away, and none of them is typing:
 *
 * - **Many distinct misses.** A person looks for somebody who is there. A script
 *   with a word list asks about everybody who might be.
 * - **Sequential probing.** `user1`, `user2`, `user3`; `aa`, `ab`, `ac`: terms of
 *   one length that differ only in their last characters. Typing a name grows
 *   the term one letter at a time instead, so a term that is the start of the
 *   next one is folded into it and counts once.
 * - **A high miss ratio** over enough lookups to mean something.
 */

/** One lookup, as the guard remembers it. */
export interface LookupRecord {
    /** The normalized term. Kept in memory only, never written anywhere. */
    readonly term: string;
    readonly hit: boolean;
    readonly at: number;
    /** Who asked, when one history holds several callers (an address shared by
     *  many accounts): typing is folded within one caller's lookups only. */
    readonly by?: string;
}

export type SweepLevel = "normal" | "suspect" | "sweep";

export interface SweepAssessment {
    readonly level: SweepLevel;
    readonly distinctMisses: number;
    readonly sequentialPairs: number;
    readonly missRatio: number;
    readonly total: number;
}

/** How far back the history is read. */
export const SWEEP_WINDOW_MS = 10 * 60_000;

/** The thresholds. A person who mistypes a few names stays well under the
 *  first; a script asking about every handle reaches the second in a minute. */
export const SWEEP_THRESHOLDS = {
    suspect: { distinctMisses: 15, sequentialPairs: 5, ratio: 0.8, ratioOver: 15 },
    sweep: { distinctMisses: 40, sequentialPairs: 12, ratio: 0.9, ratioOver: 30, ratioMisses: 25 }
} as const;

/**
 * Whether two terms look like neighbors in an enumeration: the same length,
 * the same start, and a different tail - either the last character, or a
 * trailing number.
 */
export function isSequentialStep(previous: string, next: string): boolean {
    if (previous === next) return false;
    const numbered = /^(.*?)(\d+)$/;
    const a = numbered.exec(previous);
    const b = numbered.exec(next);
    if (a && b && a[1] === b[1] && a[1] !== "") return true;
    if (previous.length !== next.length || previous.length < 2) return false;
    return previous.slice(0, -1) === next.slice(0, -1);
}

/**
 * The misses that were asked about, once each, with what was typed on the way
 * to a longer term folded into it: "jo", "joh", "john" is one search.
 */
function settledMisses(records: readonly LookupRecord[]): string[] {
    const misses = records.filter((record) => !record.hit).map((record) => record.term);
    const settled: string[] = [];
    for (let index = 0; index < misses.length; index++) {
        const term = misses[index]!;
        const next = misses[index + 1];
        if (next !== undefined && next.length > term.length && next.startsWith(term)) continue;
        settled.push(term);
    }
    return settled;
}

export function assessLookups(
    history: readonly LookupRecord[],
    now: number = Date.now()
): SweepAssessment {
    const recent = history.filter((record) => now - record.at <= SWEEP_WINDOW_MS);
    const streams = new Map<string, LookupRecord[]>();
    for (const record of recent) {
        const key = record.by ?? "";
        const stream = streams.get(key);
        if (stream) stream.push(record);
        else streams.set(key, [record]);
    }
    const missed = new Set<string>();
    let sequentialPairs = 0;
    for (const stream of streams.values()) {
        const settled = settledMisses(stream);
        for (const term of settled) missed.add(term);
        for (let index = 1; index < settled.length; index++) {
            if (isSequentialStep(settled[index - 1]!, settled[index]!)) sequentialPairs += 1;
        }
    }
    const distinctMisses = missed.size;
    const total = recent.length;
    const misses = recent.filter((record) => !record.hit).length;
    const missRatio = total === 0 ? 0 : misses / total;
    const { suspect, sweep } = SWEEP_THRESHOLDS;
    const level: SweepLevel =
        distinctMisses >= sweep.distinctMisses ||
        sequentialPairs >= sweep.sequentialPairs ||
        (total >= sweep.ratioOver &&
            missRatio >= sweep.ratio &&
            distinctMisses >= sweep.ratioMisses)
            ? "sweep"
            : distinctMisses >= suspect.distinctMisses ||
                sequentialPairs >= suspect.sequentialPairs ||
                (total >= suspect.ratioOver && missRatio >= suspect.ratio)
              ? "suspect"
              : "normal";
    return { level, distinctMisses, sequentialPairs, missRatio, total };
}

/** How long a suspect caller waits before each answer: grows with how far past
 *  the first threshold it is, capped so a real person is slowed, not stopped. */
export function suspectDelayMs(assessment: SweepAssessment): number {
    if (assessment.level !== "suspect") return 0;
    const over = Math.max(
        assessment.distinctMisses - SWEEP_THRESHOLDS.suspect.distinctMisses,
        (assessment.sequentialPairs - SWEEP_THRESHOLDS.suspect.sequentialPairs) * 3,
        0
    );
    return Math.min(400 + over * 150, 3000);
}
