/**
 * Finding a product on a menu that is already on screen: by name, by its code
 * (the SKU or the barcode a spreadsheet brought in) or by its category, with
 * accents and case ignored, so "cana" finds "Caña" and "7501" finds the EAN.
 *
 * Every word typed has to appear somewhere in the product, in any order: a
 * waiter typing "tinto rioja" means both. Names that start with what was typed
 * come first, then names that contain it, then products found only by code or
 * category; inside each group the menu keeps its own order.
 */

import { fold } from "./catalog-csv";

export interface SearchableProduct {
    readonly name: string;
    readonly sku: string | null;
    readonly categoryId: string;
}

/** What was typed, folded and split into words; empty when there is nothing to search for. */
export function searchWords(query: string): string[] {
    return fold(query).split(/\s+/).filter(Boolean);
}

export function searchProducts<P extends SearchableProduct>(
    products: readonly P[],
    query: string,
    categoryName: (id: string) => string
): P[] {
    const words = searchWords(query);
    if (words.length === 0) return [...products];
    const found: { product: P; rank: number; index: number }[] = [];
    products.forEach((product, index) => {
        const name = fold(product.name);
        const haystack = `${name} ${fold(product.sku ?? "")} ${fold(categoryName(product.categoryId))}`;
        if (!words.every((w) => haystack.includes(w))) return;
        const rank = name.startsWith(words[0] ?? "") ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
        found.push({ product, rank, index });
    });
    return found.sort((a, b) => a.rank - b.rank || a.index - b.index).map((f) => f.product);
}

/** A code as a scanner or a keyboard gives it: folded, every space dropped. */
const codeKey = (value: string) => fold(value).replace(/\s+/g, "");

/**
 * The one product whose code (SKU or barcode) is exactly what was typed or
 * scanned, for Enter to put it on the order. Null when nothing has that code,
 * or when more than one product does: two products sharing a barcode is a menu
 * mistake, and guessing between them would ring up the wrong one, so the
 * screen only filters and the waiter taps.
 */
export function exactCodeMatch<P extends SearchableProduct>(products: readonly P[], query: string): P | null {
    const code = codeKey(query);
    if (!code) return null;
    const found = products.filter((p) => p.sku !== null && codeKey(p.sku) === code);
    return found.length === 1 ? (found[0] ?? null) : null;
}

export interface TextPart {
    readonly text: string;
    readonly match: boolean;
}

/** One character folded the way `fold` folds a whole string, minus the trim. */
const foldChar = (c: string) =>
    c
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .toLowerCase();

/**
 * `text` cut into the pieces that match a word of the query and the pieces
 * between them, in order, for drawing the matches highlighted. The pieces are
 * the original characters, accents and case kept.
 */
export function matchParts(text: string, query: string): TextPart[] {
    const words = searchWords(query);
    const chars = Array.from(text);
    if (words.length === 0 || chars.length === 0) return text ? [{ text, match: false }] : [];
    // The folded text, and for each of its code units the character it came from.
    let folded = "";
    const origin: number[] = [];
    chars.forEach((c, i) => {
        const f = foldChar(c);
        folded += f;
        for (let k = 0; k < f.length; k += 1) origin.push(i);
    });
    const marked = new Array<boolean>(chars.length).fill(false);
    for (const word of words) {
        for (let at = folded.indexOf(word); at !== -1; at = folded.indexOf(word, at + word.length)) {
            for (let k = at; k < at + word.length; k += 1) marked[origin[k] ?? 0] = true;
        }
    }
    const parts: TextPart[] = [];
    chars.forEach((c, i) => {
        const match = marked[i] ?? false;
        const last = parts[parts.length - 1];
        if (last && last.match === match) parts[parts.length - 1] = { text: last.text + c, match };
        else parts.push({ text: c, match });
    });
    return parts;
}
