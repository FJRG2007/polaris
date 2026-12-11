/**
 * The options chosen for one line, checked against the product's groups: each
 * group takes between its `min` and `max` options, an option belongs to one
 * group of this product, and the price of every option comes from the
 * product, never from the device.
 *
 * Beyond a plain pick list a group can:
 * - `repeat`: take the same option more than once ("double meat" is the
 *   option twice); each one counts against `max`.
 * - `free`: give its first picks free ("two sauces included, then 0,50 each"),
 *   counted in the order they were tapped.
 * - `when`: open only once a given option is chosen (the cooking point inside
 *   "Beef patty"); a group that is closed takes nothing and asks nothing.
 *
 * And an option can be a removal (`remove`: "No onion", always free, printed
 * as a removal for the kitchen), go to a station of its own (`station`: the
 * side of fries to the kitchen while the drink stays at the bar), carry
 * allergens, take stock (its recipe, lib/stock), cost something else in one venue or area
 * (`prices`, keyed by area id or venue id), be sold out where the check
 * is (`soldOut` in the context), and be an "Other" (`other`): picking it asks
 * for a few words of the guest's own ("Other: extra crispy"), which go on the
 * ticket and the kitchen screen with it.
 *
 * Every one of those fields is optional, so groups saved before they existed
 * read exactly as they did.
 *
 * Pure: the order screen uses it to enable Add, the server to refuse a line.
 */

export interface ModifierOption {
    readonly id: string;
    readonly name: string;
    readonly price: number;
    /** A removal ("No onion"): free, and printed as one for the kitchen. */
    readonly remove?: boolean;
    /** The station it is made at when that is not the product's own; null or absent: the product's. */
    readonly station?: string | null;
    /** EU allergen keys it adds to the dish. */
    readonly allergens?: readonly string[];
    /** Its price in one area or venue, keyed by the area's or the venue's id. */
    readonly prices?: Readonly<Record<string, number>>;
    /** "Other": chosen with a few words typed at the till (`OTHER_TEXT_MAX` at most). */
    readonly other?: boolean;
}

/** The longest text an "Other" option takes. */
export const OTHER_TEXT_MAX = 60;

/** The words typed for an "Other" option, trimmed and capped; empty when there are none. */
export function otherText(raw: unknown): string {
    return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, OTHER_TEXT_MAX).trim() : "";
}

export interface ModifierChoiceGroup {
    readonly id: string;
    readonly name?: string;
    readonly min: number;
    readonly max: number;
    readonly options: readonly ModifierOption[];
    /** The same option may be chosen more than once. */
    readonly repeat?: boolean;
    /** How many picks are free before the rest are charged. */
    readonly free?: number;
    /** Open only while this option (of another group) is chosen. */
    readonly when?: string | null;
}

/** Where the line is priced and what is sold out there. */
export interface ChoiceContext {
    /** Option ids sold out ("86") where the check is. */
    readonly soldOut?: ReadonlySet<string>;
    /** The keys an option's `prices` are looked up by, most specific first: the area's id, then the venue's. */
    readonly priceKeys?: readonly string[];
}

/** One option as it is stored on the line: its total over `count` picks. */
export interface ChosenModifier {
    readonly id?: string;
    readonly name: string;
    readonly price: number;
    /** More than one of the same option; absent is one. */
    readonly count?: number;
    /** Units charged when fewer than `count` (the group's first picks are free); absent is all of them. */
    readonly paid?: number;
    readonly remove?: boolean;
    readonly station?: string;
    /** What was typed for an "Other" option. */
    readonly text?: string;
}

export type ModifierChoice =
    | { readonly ok: true; readonly modifiers: ChosenModifier[] }
    | { readonly ok: false; readonly groupId: string | null; readonly soldOut?: string; readonly missingText?: string };

/** An option's price where the check is: its area's, else its venue's, else its own; a removal is free. */
export function optionPrice(option: ModifierOption, context?: ChoiceContext): number {
    if (option.remove) return 0;
    for (const key of context?.priceKeys ?? []) {
        const price = option.prices?.[key];
        if (typeof price === "number") return price;
    }
    return option.price;
}

/** The groups open for `ids`: every group with no `when`, and each whose `when` is chosen in a group that is itself open. */
export function openGroups(groups: readonly ModifierChoiceGroup[], ids: readonly string[]): ModifierChoiceGroup[] {
    const chosen = new Set(ids);
    const open = new Set<string>();
    // A chain of `when` is at most as long as the list of groups; a loop never opens.
    for (let pass = 0; pass <= groups.length; pass += 1) {
        let grew = false;
        for (const group of groups) {
            if (open.has(group.id)) continue;
            const parent = group.when ? groups.find((g) => g.options.some((o) => o.id === group.when)) : null;
            if (!group.when || (parent && open.has(parent.id) && chosen.has(group.when))) {
                open.add(group.id);
                grew = true;
            }
        }
        if (!grew) break;
    }
    return groups.filter((g) => open.has(g.id));
}

/**
 * `texts` are the words typed for "Other" options, by option id: an "Other"
 * chosen with none is refused (`missingText`), text for any other option is
 * ignored.
 */
export function chooseModifiers(groups: readonly ModifierChoiceGroup[], ids: readonly string[], context?: ChoiceContext, texts?: Readonly<Record<string, string>>): ModifierChoice {
    const owner = new Map<string, { group: ModifierChoiceGroup; option: ModifierOption }>();
    for (const group of groups) for (const option of group.options) if (!owner.has(option.id)) owner.set(option.id, { group, option });
    const open = new Set(openGroups(groups, ids).map((g) => g.id));
    const picked = new Map<string, number>();
    for (const id of ids) {
        const found = owner.get(id);
        if (!found) return { ok: false, groupId: null };
        if (!open.has(found.group.id)) return { ok: false, groupId: found.group.id };
        if (!found.group.repeat && ids.indexOf(id) !== ids.lastIndexOf(id)) return { ok: false, groupId: found.group.id };
        if (context?.soldOut?.has(id)) return { ok: false, groupId: found.group.id, soldOut: found.option.name };
        if (found.option.other && !otherText(texts?.[id])) return { ok: false, groupId: found.group.id, missingText: id };
        picked.set(found.group.id, (picked.get(found.group.id) ?? 0) + 1);
    }
    for (const group of groups) {
        if (!open.has(group.id)) continue;
        const count = picked.get(group.id) ?? 0;
        if (count < group.min || count > group.max) return { ok: false, groupId: group.id };
    }
    // The first `free` picks of a group cost nothing, in the order they were tapped.
    const used = new Map<string, number>();
    const totals = new Map<string, { option: ModifierOption; price: number; count: number; paid: number }>();
    const order: string[] = [];
    for (const id of ids) {
        const { group, option } = owner.get(id)!;
        const n = used.get(group.id) ?? 0;
        used.set(group.id, n + 1);
        const unit = optionPrice(option, context);
        const free = n < Math.max(0, group.free ?? 0) && unit > 0;
        const price = free ? 0 : unit;
        const row = totals.get(id);
        if (row) {
            row.price += price;
            row.count += 1;
            row.paid += free ? 0 : 1;
        } else {
            totals.set(id, { option, price, count: 1, paid: free ? 0 : 1 });
            order.push(id);
        }
    }
    const modifiers = order.map((id): ChosenModifier => {
        const { option, price, count, paid } = totals.get(id)!;
        return {
            id,
            name: option.name,
            price,
            ...(count > 1 ? { count } : {}),
            ...(paid < count ? { paid } : {}),
            ...(option.remove ? { remove: true } : {}),
            ...(option.station ? { station: option.station } : {}),
            ...(option.other ? { text: otherText(texts?.[id]) } : {})
        };
    });
    return { ok: true, modifiers };
}

/**
 * A stored line's options priced again where the check now is (`priceKeys`: the
 * new area, then the venue): the same units charged, at the option's price
 * there. An option the groups no longer have, or one without an id (an older
 * line, a set menu's dish), keeps its price.
 */
export function repriceChosen<T extends { id?: string; price: number; count?: number; paid?: number; remove?: boolean }>(stored: readonly T[], groups: readonly ModifierChoiceGroup[], priceKeys: readonly string[]): T[] {
    const options = new Map(groups.flatMap((g) => g.options.map((o) => [o.id, o] as const)));
    return stored.map((m) => {
        const option = m.id ? options.get(m.id) : undefined;
        if (!option || m.remove) return m;
        const units = m.paid ?? m.count ?? 1;
        return { ...m, price: units * optionPrice(option, { priceKeys: [...priceKeys] }) };
    });
}

/**
 * Groups as a guest's phone gets them: each option at its price where the
 * guest sits (area, then venue), its per-place prices left out, and an option
 * sold out at the venue not offered. The server prices the round again.
 */
export function guestGroups<G extends ModifierChoiceGroup>(groups: readonly G[], context?: ChoiceContext): G[] {
    return groups.map((g) => ({
        ...g,
        options: g.options.filter((o) => !o.other && !context?.soldOut?.has(o.id)).map(({ prices, ...o }) => ({ ...o, price: optionPrice({ ...o, prices }, context) }))
    }));
}

/** Takes off `ids` every pick in a group that is no longer open (its option was taken off). */
function prune(groups: readonly ModifierChoiceGroup[], ids: readonly string[]): string[] {
    let current = [...ids];
    for (;;) {
        const open = openGroups(groups, current);
        const next = current.filter((id) => open.some((g) => g.options.some((o) => o.id === id)));
        if (next.length === current.length) return next;
        current = next;
    }
}

/**
 * Toggles an option on the picker: a group with `max` 1 swaps, a full group
 * ignores the tap, a sold-out option is never added. Taking an option off
 * takes off the groups it opened.
 */
export function toggleModifier(groups: readonly ModifierChoiceGroup[], ids: readonly string[], optionId: string, context?: ChoiceContext): string[] {
    if (ids.includes(optionId)) return prune(groups, ids.filter((id) => id !== optionId));
    if (context?.soldOut?.has(optionId)) return [...ids];
    const group = groups.find((g) => g.options.some((o) => o.id === optionId));
    if (!group) return [...ids];
    const inGroup = ids.filter((id) => group.options.some((o) => o.id === id));
    if (group.max === 1) return prune(groups, [...ids.filter((id) => !inGroup.includes(id)), optionId]);
    if (inGroup.length >= group.max) return [...ids];
    return [...ids, optionId];
}

/** One more (+1) or one fewer (-1) of an option in a group that repeats, within the group's `max`. */
export function stepModifier(groups: readonly ModifierChoiceGroup[], ids: readonly string[], optionId: string, delta: 1 | -1, context?: ChoiceContext): string[] {
    const group = groups.find((g) => g.options.some((o) => o.id === optionId));
    if (!group) return [...ids];
    if (delta < 0) {
        const at = ids.lastIndexOf(optionId);
        return at === -1 ? [...ids] : prune(groups, [...ids.slice(0, at), ...ids.slice(at + 1)]);
    }
    if (!group.repeat && ids.includes(optionId)) return [...ids];
    if (context?.soldOut?.has(optionId)) return [...ids];
    const inGroup = ids.filter((id) => group.options.some((o) => o.id === id)).length;
    return inGroup >= group.max ? [...ids] : [...ids, optionId];
}

/** How many times an option is chosen. */
export function countOf(ids: readonly string[], optionId: string): number {
    return ids.filter((id) => id === optionId).length;
}

/** Every allergen the chosen options add, each once. */
export function optionAllergens(groups: readonly ModifierChoiceGroup[], ids: readonly string[]): string[] {
    const chosen = new Set(ids);
    return [...new Set(groups.flatMap((g) => g.options.filter((o) => chosen.has(o.id)).flatMap((o) => o.allergens ?? [])))];
}

/**
 * A product's groups with the shared groups it uses (`refs`, ids of the
 * venue's library) after its own, each group once. A shared group that is
 * gone is skipped.
 */
export function withShared<G extends { readonly id: string }>(own: readonly G[], refs: readonly string[] | null | undefined, library: ReadonlyArray<{ readonly id: string; readonly groups: readonly G[] }>): G[] {
    const out = [...own];
    const seen = new Set(own.map((g) => g.id));
    for (const ref of refs ?? []) {
        const set = library.find((s) => s.id === ref);
        for (const group of set?.groups ?? []) {
            if (seen.has(group.id)) continue;
            seen.add(group.id);
            out.push(group);
        }
    }
    return out;
}

/**
 * The shared sets a product offers: its own refs first, then the ones its
 * category lends every product in it, each once.
 */
export function setRefsOf(product: { readonly modifierSets?: readonly string[] | null; readonly category?: { readonly modifierSets?: readonly string[] | null } | null }): string[] {
    return [...new Set([...(product.modifierSets ?? []), ...(product.category?.modifierSets ?? [])])];
}

/** What `current` becomes with `attach` added after it and `detach` taken off; order kept, no repeats. */
export function nextSets(current: readonly string[], attach: readonly string[] = [], detach: readonly string[] = []): string[] {
    const off = new Set(detach);
    return [...new Set([...current, ...attach])].filter((id) => !off.has(id));
}

/** How a chosen option reads on a ticket or a screen: "2x Bacon", "No onion", "Other: extra crispy" (`without` words the removal). */
export function modifierLabel(m: { readonly name: string; readonly count?: number; readonly remove?: boolean; readonly text?: string }, without: (name: string) => string): string {
    const base = m.remove ? without(m.name) : m.name;
    const name = m.text ? `${base}: ${m.text}` : base;
    return m.count && m.count > 1 ? `${m.count}x ${name}` : name;
}

/** The option ids a stored line's modifiers stand for, each as many times as it was chosen (a repeated round). */
export function idsOfChosen(groups: readonly ModifierChoiceGroup[], chosen: ReadonlyArray<{ readonly id?: string; readonly name: string; readonly count?: number }>): string[] {
    const options = groups.flatMap((g) => g.options);
    return chosen.flatMap((m) => {
        const option = options.find((o) => (m.id ? o.id === m.id : o.name === m.name));
        return option ? Array.from({ length: Math.max(1, m.count ?? 1) }, () => option.id) : [];
    });
}

/**
 * A stored line's options as a station reads them: "2x Bacon", "No onion";
 * an option made at a station of its own is left out, since its own line is
 * there. Unreadable entries are skipped.
 */
export function stationLabels(raw: unknown, without: (name: string) => string): string[] {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((m) => {
        if (!m || typeof m !== "object" || typeof (m as { name?: unknown }).name !== "string") return [];
        const option = m as { name: string; count?: unknown; remove?: unknown; station?: unknown; text?: unknown };
        if (typeof option.station === "string" && option.station !== "" && option.remove !== true) return [];
        const text = otherText(option.text);
        return [modifierLabel({ name: option.name, count: typeof option.count === "number" ? option.count : undefined, remove: option.remove === true, ...(text ? { text } : {}) }, without)];
    });
}
