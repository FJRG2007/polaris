/**
 * What a model picker says about a model beside its name - how much it reads,
 * what it costs, whether it thinks and sees images - and how a list is
 * narrowed and sorted by it. Every fact is optional: a model the catalog does
 * not know is listed with its name alone, never with a guess.
 *
 * Pure and client-safe.
 */

export interface ModelFacts {
    /** The window in tokens. */
    readonly context?: number;
    /** US dollars per million tokens read, and written. */
    readonly costIn?: number;
    readonly costOut?: number;
    readonly reasoning?: boolean;
    readonly images?: boolean;
    /** The day it was published, as the catalog writes it (`2026-11-05`). */
    readonly released?: string;
}

/** The catalog fields the facts are read from, all of them optional. */
export interface FactSource {
    readonly reasoning?: boolean;
    readonly attachment?: boolean;
    readonly inputs?: readonly string[];
    readonly contextTokens?: number;
    readonly providerContextTokens?: number | null;
    readonly costInput?: number | null;
    readonly costOutput?: number | null;
    readonly releaseDate?: string | null;
}

/** A catalog entry's facts, only the known ones, so a list of thousands of
 *  models carries nothing for what is unknown. */
export function modelFacts(from: FactSource): ModelFacts {
    const context = from.providerContextTokens ?? from.contextTokens ?? 0;
    const images = from.inputs?.length ? from.inputs.includes("image") : from.attachment;
    return {
        ...(context > 0 ? { context } : {}),
        ...(typeof from.costInput === "number" ? { costIn: from.costInput } : {}),
        ...(typeof from.costOutput === "number" ? { costOut: from.costOutput } : {}),
        ...(from.reasoning ? { reasoning: true } : {}),
        ...(images ? { images: true } : {}),
        ...(from.releaseDate ? { released: from.releaseDate } : {})
    };
}

export const MODEL_FILTERS = ["reasoning", "images", "free"] as const;
export type ModelFilter = (typeof MODEL_FILTERS)[number];

export const MODEL_SORTS = ["suggested", "newest", "cheapest", "context"] as const;
export type ModelSort = (typeof MODEL_SORTS)[number];

export const isFree = (facts: ModelFacts | undefined): boolean =>
    facts?.costIn === 0 && (facts.costOut ?? 0) === 0;

function passes(facts: ModelFacts | undefined, filter: ModelFilter): boolean {
    if (filter === "free") return isFree(facts);
    return facts?.[filter] === true;
}

/** The rows every one of `filters` lets through. */
export function filterModels<T extends { facts?: ModelFacts }>(
    rows: readonly T[],
    filters: readonly ModelFilter[]
): T[] {
    return rows.filter((row) => filters.every((filter) => passes(row.facts, filter)));
}

/** The filters worth offering: the ones that tell these models apart. */
export function usefulFilters(rows: readonly { facts?: ModelFacts }[]): ModelFilter[] {
    return MODEL_FILTERS.filter(
        (filter) =>
            rows.some((row) => passes(row.facts, filter)) &&
            rows.some((row) => !passes(row.facts, filter))
    );
}

/** What a row is sorted by, the smallest first; null when it is not known. */
function rank(facts: ModelFacts | undefined, sort: ModelSort): number | null {
    if (sort === "context") return facts?.context ? -facts.context : null;
    if (sort === "newest") {
        const day = facts?.released ? Date.parse(facts.released) : Number.NaN;
        return Number.isNaN(day) ? null : -day;
    }
    if (facts?.costIn === undefined) return null;
    return facts.costIn + (facts.costOut ?? 0);
}

/** The rows in order, the ones without the fact last. Stable, so equal rows
 *  keep the order they were suggested in. */
export function sortModels<T extends { facts?: ModelFacts }>(
    rows: readonly T[],
    sort: ModelSort
): T[] {
    if (sort === "suggested") return [...rows];
    return rows
        .map((row) => ({ row, at: rank(row.facts, sort) }))
        .sort((a, b) =>
            a.at === null || b.at === null
                ? Number(a.at === null) - Number(b.at === null)
                : a.at - b.at
        )
        .map(({ row }) => row);
}

/** "200K" in the reader's language; null when the window is not known. */
export function contextLabel(facts: ModelFacts | undefined, locale: string): string | null {
    if (!facts?.context) return null;
    return new Intl.NumberFormat(locale, {
        notation: "compact",
        maximumSignificantDigits: 3
    }).format(facts.context);
}

/** "$3 / $15": dollars per million tokens read and written. Null when either
 *  is unknown, and for a free model, which has a word of its own. */
export function priceLabel(facts: ModelFacts | undefined, numberLocale: string): string | null {
    if (facts?.costIn === undefined || facts.costOut === undefined || isFree(facts)) return null;
    // Whole dollars without cents, cents as cents, and what is under ten cents
    // with the digit that tells it from the next.
    const amount = (value: number) => {
        const places = Number.isInteger(value) ? 0 : value >= 0.1 ? 2 : 3;
        return new Intl.NumberFormat(numberLocale, {
            style: "currency",
            currency: "USD",
            minimumFractionDigits: Math.min(places, 2),
            maximumFractionDigits: places
        }).format(value);
    };
    return `${amount(facts.costIn)} / ${amount(facts.costOut)}`;
}
