/**
 * Typing from a phone's on-screen keyboard.
 *
 * A phone keyboard only opens for a focused text field, and most of what it
 * produces never arrives as a usable keydown: Android reports key 229 for
 * every letter, and autocorrect replaces whole words at once. So, as noVNC
 * does, the screen keeps a hidden textarea holding a fixed sentinel, and after
 * every change works out what was typed by comparing the field with what it
 * held before: characters added after the common start are text, characters
 * removed are backspaces. The field is then put back to the sentinel.
 */

/** Kept in the field so a backspace always has something to delete. */
export const SENTINEL = "    ";

export interface Typed {
    readonly backspaces: number;
    readonly text: string;
}

/** What turned `previous` into `next`: backspaces to send, then text to type. */
export function diffTyped(previous: string, next: string): Typed {
    const before = Array.from(previous);
    const after = Array.from(next);
    let common = 0;
    while (common < before.length && common < after.length && before[common] === after[common]) common++;
    return { backspaces: before.length - common, text: after.slice(common).join("") };
}
