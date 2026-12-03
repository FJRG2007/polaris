/**
 * The Emoji & Symbols grid as data: which sections it shows for a search, the
 * rows the virtual list draws, and where an arrow key moves the selection. Pure,
 * so the keyboard can be asserted without drawing anything.
 */

import type { EmojiPreferences } from "./preferences";
import { searchCatalog, type CatalogEntry, type EmojiCategory } from "./catalog";

/** Tiles per row, as Raycast's grid on the owner's screenshot. */
export const GRID_COLUMNS = 8;

export type SectionKey = "favorites" | "recent" | "results" | EmojiCategory;

export interface GridSection {
    readonly key: SectionKey;
    readonly entries: readonly CatalogEntry[];
}

/** A row of the virtual list: a section's heading, or up to `GRID_COLUMNS` tiles. */
export type GridRow =
    | { readonly kind: "heading"; readonly section: SectionKey }
    | { readonly kind: "tiles"; readonly section: SectionKey; readonly start: number; readonly count: number };

const bare = (char: string) => char.replace(/️/g, "");

function pick(entries: readonly CatalogEntry[], chars: readonly string[]): CatalogEntry[] {
    const byChar = new Map(entries.map((entry) => [bare(entry.char), entry]));
    return chars.flatMap((char) => byChar.get(bare(char)) ?? []);
}

/**
 * What the grid shows. A search is one "Results" section with the recently
 * used matches first; browsing is favorites, then recently used, then every
 * category (or the one picked) under its own heading.
 */
export function gridSections(
    catalog: readonly CatalogEntry[],
    query: string,
    category: EmojiCategory | null,
    preferences: EmojiPreferences
): GridSection[] {
    const inCategory = (entry: CatalogEntry) => category === null || entry.category === category;
    if (query.trim()) {
        const found = searchCatalog(catalog, query, category);
        const recent = new Map(preferences.recent.map((char, at) => [bare(char), at]));
        const used = found.filter((entry) => recent.has(bare(entry.char)));
        used.sort((left, right) => recent.get(bare(left.char))! - recent.get(bare(right.char))!);
        const rest = found.filter((entry) => !recent.has(bare(entry.char)));
        return found.length > 0 ? [{ key: "results", entries: [...used, ...rest] }] : [];
    }
    const sections: GridSection[] = [];
    const favorites = pick(catalog, preferences.favorites).filter(inCategory);
    if (favorites.length > 0) sections.push({ key: "favorites", entries: favorites });
    const recent = pick(catalog, preferences.recent).filter(inCategory);
    if (recent.length > 0) sections.push({ key: "recent", entries: recent });
    const groups = new Map<EmojiCategory, CatalogEntry[]>();
    for (const entry of catalog) {
        if (!inCategory(entry)) continue;
        const list = groups.get(entry.category) ?? [];
        list.push(entry);
        groups.set(entry.category, list);
    }
    for (const [key, entries] of groups) sections.push({ key, entries });
    return sections;
}

/** The sections, flattened: every tile in order, which is what a position counts. */
export function gridEntries(sections: readonly GridSection[]): CatalogEntry[] {
    return sections.flatMap((section) => section.entries);
}

/** The rows the virtual list draws, a heading before each section's tiles. */
export function gridRows(sections: readonly GridSection[], columns = GRID_COLUMNS): GridRow[] {
    const rows: GridRow[] = [];
    let start = 0;
    for (const section of sections) {
        rows.push({ kind: "heading", section: section.key });
        for (let at = 0; at < section.entries.length; at += columns) {
            rows.push({ kind: "tiles", section: section.key, start: start + at, count: Math.min(columns, section.entries.length - at) });
        }
        start += section.entries.length;
    }
    return rows;
}

/** The row index that holds a tile position. */
export function rowOf(rows: readonly GridRow[], position: number): number {
    return rows.findIndex((row) => row.kind === "tiles" && position >= row.start && position < row.start + row.count);
}

/**
 * Where a key moves the selection, or null when it is not a moving key. Left
 * and right step through the tiles in order; up and down go to the row above
 * or below, across section headings, keeping the column where that row has
 * one; Page Up and Page Down move `page` rows; Home and End the first and last.
 */
export function stepGrid(key: string, active: number, rows: readonly GridRow[], page = 5): number | null {
    const tiles = rows.filter((row): row is Extract<GridRow, { kind: "tiles" }> => row.kind === "tiles");
    const last = tiles.length > 0 ? tiles[tiles.length - 1]!.start + tiles[tiles.length - 1]!.count - 1 : -1;
    if (last < 0) return null;
    if (key === "ArrowRight") return Math.min(last, active + 1);
    if (key === "ArrowLeft") return Math.max(0, active - 1);
    if (key === "Home") return 0;
    if (key === "End") return last;
    const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? page : key === "PageUp" ? -page : 0;
    if (step === 0) return null;
    const here = tiles.findIndex((row) => active >= row.start && active < row.start + row.count);
    if (here < 0) return 0;
    const column = active - tiles[here]!.start;
    const target = tiles[Math.max(0, Math.min(tiles.length - 1, here + step))]!;
    return target.start + Math.min(column, target.count - 1);
}
