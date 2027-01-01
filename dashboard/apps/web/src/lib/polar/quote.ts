/** Longest selection one quote carries. */
export const QUOTE_MAX = 2_000;

/** A selected passage as a Markdown quote, added under what is in the box. */
export function withQuote(box: string, selected: string): string {
    const quoted = selected
        .trim()
        .slice(0, QUOTE_MAX)
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    if (!selected.trim()) return box;
    return box.trim() ? `${box.trimEnd()}\n\n${quoted}\n\n` : `${quoted}\n\n`;
}
