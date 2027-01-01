/** Guesses compared the way people mean them: case, accents, spaces and
 *  hyphens never count. */

export function normalizeGuess(text: string): string {
    return text
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

const packed = (text: string) => normalizeGuess(text).replace(/ /g, "");

/** `exact`: the line is the word. `contains`: the line would give it away. */
export function judgeGuess(line: string, words: readonly string[]): "exact" | "contains" | "miss" {
    const said = packed(line);
    if (words.some((word) => packed(word) === said)) return "exact";
    return words.some((word) => said.includes(packed(word))) ? "contains" : "miss";
}
