/**
 * What a new line does inside a Markdown list, in the composer: the next item
 * starts with its own marker, numbers counting on, and a new line on an item
 * with nothing in it ends the list. Pure.
 */

const ITEM = /^([ \t]*(?:>[ \t]?)*[ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;

export type ListBreak =
    /** Typed at the caret, in place of a bare new line. */
    | { readonly insert: string }
    /** The empty item's marker, taken out instead of adding a line. */
    | { readonly removeFrom: number };

/** Null when the caret is not in a list item, and a new line is only that. */
export function listBreak(text: string, caret: number): ListBreak | null {
    const before = text.slice(0, caret);
    const start = before.lastIndexOf("\n") + 1;
    const item = ITEM.exec(before.slice(start));
    if (!item) return null;
    // A list inside a code block is code.
    if ((before.match(/^[ \t]*(?:```|~~~)/gm) ?? []).length % 2 === 1) return null;
    const [marker, indent = "", bullet, number, mark = "", gap = " ", task] = item;
    const end = text.indexOf("\n", caret);
    const rest = text.slice(start + marker.length, end < 0 ? text.length : end);
    if (!rest.trim()) return { removeFrom: start + indent.length };
    const next = bullet ?? `${Number(number) + 1}${mark}`;
    return { insert: `\n${indent}${next}${gap}${task ? "[ ] " : ""}` };
}
