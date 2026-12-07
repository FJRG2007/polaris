/**
 * Sold-out extras ("86" an option): every option on the menu once - from the
 * products' own groups and the shared ones alike - named by its group, which
 * of them a venue has marked out, and the one-option flip the screens apply
 * optimistically before the server answers. The kitchen's sold-out panel and
 * the manager's extras list read the same list; the till and the guest menu
 * then leave a sold-out option out (model/modifiers `soldOut`).
 *
 * Pure.
 */

export interface MenuOption {
    readonly id: string;
    readonly name: string;
    /** The group it is chosen in ("Sauces"), for telling two "Large" apart. */
    readonly group: string;
}

interface Group {
    readonly name: string;
    readonly options: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

interface MenuLike {
    readonly products: ReadonlyArray<{ readonly modifiers: readonly Group[] }>;
    readonly modifierSets?: ReadonlyArray<{ readonly groups: readonly Group[] }>;
}

/** Every option on the menu once (the first group naming it wins), by name. */
export function menuOptions(menu: MenuLike | null | undefined): MenuOption[] {
    if (!menu) return [];
    const seen = new Map<string, MenuOption>();
    const groups = [...menu.products.flatMap((p) => p.modifiers), ...(menu.modifierSets ?? []).flatMap((s) => s.groups)];
    for (const group of groups) for (const option of group.options) if (!seen.has(option.id)) seen.set(option.id, { id: option.id, name: option.name, group: group.name });
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The options of `options` a venue has out, in the list's order: one sold out but gone from the menu is not counted. */
export function soldOutOptions(options: readonly MenuOption[], soldOut: readonly string[] | undefined): MenuOption[] {
    const out = new Set(soldOut ?? []);
    return options.filter((o) => out.has(o.id));
}

/** Options matching a search on the option's name or its group's, case and accents folded. */
export function searchOptions(options: readonly MenuOption[], query: string): MenuOption[] {
    const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
    const needle = fold(query.trim());
    return needle ? options.filter((o) => fold(`${o.name} ${o.group}`).includes(needle)) : [...options];
}

/** A venue's sold-out list with one option marked out or back; the same answer twice changes nothing. */
export function flipOption(soldOut: readonly string[] | undefined, optionId: string, out: boolean): string[] {
    const list = soldOut ?? [];
    const has = list.includes(optionId);
    if (has === out) return [...list];
    return out ? [...list, optionId] : list.filter((id) => id !== optionId);
}
