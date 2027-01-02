/** The part of a job's live log a tab holds on to. */

/** The end of `text`, at most `max` characters, starting on a whole line. */
export function keepTail(text: string, max: number): string {
    if (text.length <= max) return text;
    const from = text.indexOf("\n", text.length - max - 1);
    return from < 0 ? text.slice(-max) : text.slice(from + 1);
}
