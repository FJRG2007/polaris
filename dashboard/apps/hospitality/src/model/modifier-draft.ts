/**
 * The product dialog's sizes and extras as the manager types them, and the
 * modifier groups they save as. A size ("Caña", "Doble", "Jarra") is a
 * required group that takes one option; extras are an optional group that
 * takes up to `max`. Each option's price is what it adds to the product's
 * (negative for a smaller size). Ids are kept, so an order that already
 * names an option still finds it after an edit.
 *
 * Pure: the dialog checks every field against it as the person types, and the
 * server checks the same groups again with `modifierGroupSchema`.
 */

import { parsePrice } from "./catalog-csv";
import type { ModifierGroup } from "./schemas";

export interface OptionDraft {
    readonly id: string;
    readonly name: string;
    /** As typed: "0,50", "-1", or empty for no change in price. */
    readonly price: string;
    /** A removal ("No onion"): free, printed as one. */
    readonly remove?: boolean;
    /** Made at another station; null or absent: with the dish. */
    readonly station?: string | null;
    readonly allergens?: readonly string[];
    /** Its price in an area or venue, as typed, keyed by its id; empty is the price above. */
    readonly prices?: Readonly<Record<string, string>>;
    /** "Other": the waiter types the guest's words when choosing it. */
    readonly other?: boolean;
}

export interface GroupDraft {
    readonly id: string;
    readonly name: string;
    /** The waiter cannot add the line without choosing. */
    readonly required: boolean;
    /** How many options the line may take. */
    readonly max: number;
    readonly options: readonly OptionDraft[];
    /** The same option may be chosen more than once ("double meat"). */
    readonly repeat?: boolean;
    /** How many picks are free before the rest are charged. */
    readonly free?: number;
    /** Open only once this option (of another group) is chosen. */
    readonly when?: string | null;
}

/** The limits the schema accepts, so the dialog cannot offer more. */
export const MAX_GROUPS = 10;
export const MAX_OPTIONS = 40;
export const MAX_PICKS = 20;
const MAX_DELTA = 100_000;

export type GroupProblem = "name" | "options";
export type OptionProblem = "name" | "price" | "repeated" | "placePrice";

export interface DraftCheck {
    readonly groups: ReadonlyArray<{ readonly group: GroupProblem | null; readonly options: ReadonlyArray<OptionProblem | null> }>;
    readonly ok: boolean;
}

/** An option's price as typed, in cents: empty is 0, a leading "-" makes it cheaper. Null when it cannot be read. */
export function parseDelta(raw: string): number | null {
    const text = raw.trim();
    if (text === "") return 0;
    const negative = text.startsWith("-");
    const cents = parsePrice(negative ? text.slice(1) : text);
    if (cents === null || cents > MAX_DELTA) return null;
    return negative ? -cents : cents;
}

/** Saved groups back into the editor's fields. */
export function toDrafts(groups: readonly ModifierGroup[], typed: (cents: number) => string): GroupDraft[] {
    return groups.map((g) => ({
        id: g.id,
        name: g.name,
        required: g.min > 0,
        max: g.max,
        options: g.options.map((o) => ({
            id: o.id,
            name: o.name,
            price: signed(o.price, typed),
            ...(o.remove ? { remove: true } : {}),
            ...(o.other ? { other: true } : {}),
            ...(o.station ? { station: o.station } : {}),
            ...(o.allergens?.length ? { allergens: [...o.allergens] } : {}),
            ...(o.prices && Object.keys(o.prices).length > 0 ? { prices: Object.fromEntries(Object.entries(o.prices).map(([k, v]) => [k, signed(v, typed) || "0"])) } : {})
        })),
        ...(g.repeat ? { repeat: true } : {}),
        ...(g.free ? { free: g.free } : {}),
        ...(g.when ? { when: g.when } : {})
    }));
}

function signed(cents: number, typed: (cents: number) => string): string {
    return cents === 0 ? "" : cents < 0 ? `-${typed(-cents)}` : typed(cents);
}

/** Every field's problem, or null; `ok` only when every group can be saved. */
export function checkDrafts(drafts: readonly GroupDraft[]): DraftCheck {
    let ok = true;
    const groups = drafts.map((g) => {
        const seen = new Set<string>();
        const options = g.options.map((o): OptionProblem | null => {
            const folded = o.name.trim().toLocaleLowerCase();
            let problem: OptionProblem | null = null;
            if (folded === "") problem = "name";
            else if (seen.has(folded)) problem = "repeated";
            else if (parseDelta(o.price) === null) problem = "price";
            else if (Object.values(o.prices ?? {}).some((v) => v.trim() !== "" && parseDelta(v) === null)) problem = "placePrice";
            seen.add(folded);
            return problem;
        });
        const group: GroupProblem | null = g.name.trim() === "" ? "name" : g.options.length === 0 ? "options" : null;
        if (group || options.some((x) => x !== null)) ok = false;
        return { group, options };
    });
    return { groups, ok };
}

/**
 * The groups to save. A required group takes at least one option; `max` is
 * held between that floor and the number of options, so a group can always
 * be satisfied. Call after `checkDrafts` says ok.
 */
export function toGroups(drafts: readonly GroupDraft[]): ModifierGroup[] {
    return drafts.map((g) => {
        const min = g.required ? 1 : 0;
        // A group that repeats may take one option many times; any other at most one of each.
        const max = Math.min(Math.max(g.max, min, 1), g.repeat ? MAX_PICKS : g.options.length, MAX_PICKS);
        return {
            id: g.id,
            name: g.name.trim(),
            min,
            max,
            options: g.options.map((o) => {
                const prices = Object.entries(o.prices ?? {}).flatMap(([key, v]) => (v.trim() === "" ? [] : [[key, parseDelta(v) ?? 0] as const]));
                return {
                    id: o.id,
                    name: o.name.trim(),
                    // A removal never costs anything.
                    price: o.remove ? 0 : (parseDelta(o.price) ?? 0),
                    ...(o.remove ? { remove: true } : {}),
                    // A removal is a fixed word; "Other" is the guest's own, so an option is one or the other.
                    ...(o.other && !o.remove ? { other: true } : {}),
                    ...(o.station ? { station: o.station } : {}),
                    ...(o.allergens?.length ? { allergens: [...o.allergens] as ModifierGroup["options"][number]["allergens"] } : {}),
                    ...(prices.length > 0 && !o.remove ? { prices: Object.fromEntries(prices) } : {})
                };
            }),
            ...(g.repeat ? { repeat: true } : {}),
            ...(g.free && g.free > 0 ? { free: Math.min(g.free, MAX_PICKS) } : {}),
            // A group opens after an option of another group, never one of its own.
            ...(g.when && !g.options.some((o) => o.id === g.when) && drafts.some((d) => d.options.some((o) => o.id === g.when)) ? { when: g.when } : {})
        };
    });
}

