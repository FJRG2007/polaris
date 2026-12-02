/**
 * Emoji & Symbols in the on-page launcher: the dashboard palette's own catalog
 * (`apps/web/src/lib/emoji`, Unicode and CLDR names in every language Polaris
 * speaks), searched the same way, and put where the reader was typing.
 *
 * The catalog is bundled into the launcher script rather than loaded as a
 * chunk: that script is injected into the page by the worker, where a dynamic
 * import has nowhere to load from.
 */

import { CATALOG_LINES, CATALOG_LOCALES } from "../../../web/src/lib/emoji/catalog-data";
import { entryName, parseCatalog, searchCatalog, type CatalogEntry } from "../../../web/src/lib/emoji/catalog";

export type { CatalogEntry };

/** Tiles per row, as the palette's grid draws them. */
export const EMOJI_COLUMNS = 8;

/** What is typed before the words to search emoji directly: ":heart". */
export const EMOJI_PREFIX = ":";

let catalog: readonly CatalogEntry[] | null = null;

function entries(): readonly CatalogEntry[] {
    catalog ??= parseCatalog(CATALOG_LINES, CATALOG_LOCALES);
    return catalog;
}

/** The tiles for what was typed, at most a few rows' worth past the first screen. */
export function findEmoji(query: string, limit = 240): readonly CatalogEntry[] {
    return searchCatalog(entries(), query, null).slice(0, limit);
}

export function emojiName(entry: CatalogEntry, locale: string): string {
    return entryName(entry, locale);
}

/** The next tile for an arrow key in a grid of `count` tiles, or null for any other key. */
export function stepTile(key: string, at: number, count: number, columns = EMOJI_COLUMNS): number | null {
    if (count === 0) return null;
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    const by = moves[key];
    if (by === undefined) return null;
    const next = at + by;
    if (next < 0) return key === "ArrowUp" ? at : 0;
    return Math.min(next, count - 1);
}

/**
 * Whether the element the reader was typing in takes text: a text-like input or
 * textarea that can be written, or an editable region. Never a password field.
 */
export function takesText(element: Element | null): element is HTMLElement {
    if (!element) return false;
    if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled;
    if (element instanceof HTMLInputElement) {
        const textual = ["text", "search", "email", "url", "tel", ""].includes(element.type);
        return textual && !element.readOnly && !element.disabled;
    }
    return element instanceof HTMLElement && element.isContentEditable;
}

/**
 * Put the text where the reader was typing, as a typed insertion (so the
 * page's own undo and input handlers see it). False when there was no such
 * place or the page refused it.
 */
export function insertInto(element: Element | null, text: string): boolean {
    if (!takesText(element)) return false;
    element.focus();
    try {
        // Deprecated but still the only insertion pages see as typing, in every browser.
        return document.execCommand("insertText", false, text);
    } catch {
        return false;
    }
}
