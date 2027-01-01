/** A paste this long goes as a file rather than as words in the box. */
export const LONG_PASTE = 32 * 1024;

/** Whether pasted words should be attached as a file: they are very long, or
 *  the box has no room for them and would cut them off. */
export function pasteBecomesFile(
    pasted: string,
    /** What the box already holds, without what the paste replaces. */
    held: number,
    most: number
): boolean {
    return pasted.length >= LONG_PASTE || held + pasted.length > most;
}
