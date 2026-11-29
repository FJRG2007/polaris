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
}

export interface GroupDraft {
    readonly id: string;
    readonly name: string;
    /** The waiter cannot add the line without choosing. */
    readonly required: boolean;
    /** How many options the line may take. */
    readonly max: number;
    readonly options: readonly OptionDraft[];
}

/** The limits the schema accepts, so the dialog cannot offer more. */
export const MAX_GROUPS = 10;
export const MAX_OPTIONS = 40;
export const MAX_PICKS = 20;
const MAX_DELTA = 100_000;

export type GroupProblem = "name" | "options";
export type OptionProblem = "name" | "price" | "repeated";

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
        options: g.options.map((o) => ({ id: o.id, name: o.name, price: o.price === 0 ? "" : o.price < 0 ? `-${typed(-o.price)}` : typed(o.price) }))
    }));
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
        const max = Math.min(Math.max(g.max, min, 1), g.options.length, MAX_PICKS);
        return {
            id: g.id,
            name: g.name.trim(),
            min,
            max,
            options: g.options.map((o) => ({ id: o.id, name: o.name.trim(), price: parseDelta(o.price) ?? 0 }))
        };
    });
}

