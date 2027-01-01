/**
 * Find in a conversation: which of its blocks hold what was typed, and where in
 * a block's text the hits are. Case and accents are ignored.
 */

/** Lower case without accents, one code unit for each one of `text`, so a
 *  place in the folded text is the same place in the text. */
export function foldForFind(text: string): string {
    let folded = "";
    for (let at = 0; at < text.length; at++) {
        const unit = text[at]!;
        const plain = unit.normalize("NFD")[0]!.toLowerCase();
        folded += plain.length === 1 ? plain : unit;
    }
    return folded;
}

/** Where `query` starts in `text`, every time, without overlaps. */
export function findOffsets(text: string, query: string): number[] {
    const wanted = foldForFind(query);
    if (!wanted) return [];
    const folded = foldForFind(text);
    const found: number[] = [];
    for (let at = folded.indexOf(wanted); at !== -1; at = folded.indexOf(wanted, at + wanted.length))
        found.push(at);
    return found;
}

/** The blocks that hold `query` somewhere, by their position. */
export function findBlocks(texts: readonly string[], query: string): number[] {
    const wanted = foldForFind(query.trim());
    if (!wanted) return [];
    const found: number[] = [];
    texts.forEach((text, index) => {
        if (foldForFind(text).includes(wanted)) found.push(index);
    });
    return found;
}

/** The block to show after the matches changed: the one already shown while it
 *  still matches, else the newest. */
export function keptMatch(matches: readonly number[], shown: number | null): number | null {
    if (shown !== null && matches.includes(shown)) return shown;
    return matches.at(-1) ?? null;
}

/** The block above (`-1`) or below (`1`) the shown one, round at the ends. */
export function nextMatch(
    matches: readonly number[],
    shown: number | null,
    step: 1 | -1
): number | null {
    if (matches.length === 0) return null;
    const at = shown === null ? -1 : matches.indexOf(shown);
    if (at === -1) return matches[step === 1 ? 0 : matches.length - 1]!;
    return matches[(at + step + matches.length) % matches.length]!;
}
