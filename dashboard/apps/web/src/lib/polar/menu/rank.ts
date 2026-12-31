/**
 * Matching for the "/" and "@" menus: exact, start of the name, start of a
 * word, inside it, its letters in order, then one or two typos. `ranges` are
 * the matched letters to highlight; a typo match highlights none, since what
 * it matched is not what was typed.
 */

export interface RankedMatch {
    /** Lower is better. */
    readonly score: number;
    readonly ranges: readonly (readonly [number, number])[];
}

const MARKS = /[\u0300-\u036f]/g;
const SEPARATOR = /[\s_\-:/.@]/;
/** Longest query compared letter by letter for typos. */
const TYPO_MOST = 32;

/** Lowercased without accents, one character for one, so ranges still fit. */
function fold(text: string): string {
    let out = "";
    for (let at = 0; at < text.length; at++) {
        const char = text[at]!;
        const base = char.normalize("NFD").replace(MARKS, "").toLowerCase();
        out += base.length === 1 ? base : char;
    }
    return out;
}

function wordStarts(text: string, folded: string): number[] {
    const starts: number[] = [];
    for (let at = 0; at < folded.length; at++) {
        if (SEPARATOR.test(folded[at]!)) continue;
        const before = text[at - 1];
        const camel = before !== undefined && /[a-z]/.test(before) && /[A-Z]/.test(text[at]!);
        if (at === 0 || camel || SEPARATOR.test(before!)) starts.push(at);
    }
    return starts;
}

/** Edits (a swap of neighbours counting as one) from `query` to the closest
 *  start of `word`, or `budget + 1` when past it. */
function typoDistance(query: string, word: string, budget: number): number {
    let previous: number[] = [];
    let current = Array.from({ length: query.length + 1 }, (_, i) => i);
    let best = current[query.length]!;
    const most = Math.min(word.length, query.length + budget);
    for (let j = 1; j <= most; j++) {
        const next = [j];
        for (let i = 1; i <= query.length; i++) {
            const same = query[i - 1] === word[j - 1] ? 0 : 1;
            let cost = Math.min(next[i - 1]! + 1, current[i]! + 1, current[i - 1]! + same);
            if (i > 1 && j > 1 && query[i - 1] === word[j - 2] && query[i - 2] === word[j - 1]) {
                cost = Math.min(cost, previous[i - 2]! + 1);
            }
            next.push(cost);
        }
        previous = current;
        current = next;
        best = Math.min(best, current[query.length]!);
    }
    return Math.min(best, budget + 1);
}

export function rankMatch(query: string, text: string): RankedMatch | null {
    if (!query) return { score: 0, ranges: [] };
    const q = fold(query);
    const t = fold(text);
    const span = (at: number): RankedMatch["ranges"] => [[at, at + q.length]];
    if (t === q) return { score: 0, ranges: span(0) };
    if (t.startsWith(q)) return { score: 1, ranges: span(0) };
    const starts = wordStarts(text, t);
    const word = starts.find((at) => t.startsWith(q, at));
    if (word !== undefined) return { score: 2, ranges: span(word) };
    const inside = t.indexOf(q);
    if (inside >= 0) return { score: 3, ranges: span(inside) };
    const letters: [number, number][] = [];
    let found = 0;
    for (let at = 0; at < t.length && found < q.length; at++) {
        if (t[at] !== q[found]) continue;
        const last = letters.at(-1);
        if (last && last[1] === at) last[1] = at + 1;
        else letters.push([at, at + 1]);
        found++;
    }
    if (found === q.length) return { score: 4, ranges: letters };
    if (q.length < 4 || q.length > TYPO_MOST) return null;
    const budget = q.length >= 8 ? 2 : 1;
    const close = starts.some((at) => typoDistance(q, t.slice(at), budget) <= budget);
    return close ? { score: 5, ranges: [] } : null;
}

/** The items that match, best first; ties keep their own order. */
export function ranked<T>(items: readonly T[], key: (item: T) => string, query: string): T[] {
    return items
        .flatMap((item, index) => {
            const match = rankMatch(query, key(item));
            return match ? [{ item, index, score: match.score }] : [];
        })
        .sort((a, b) => a.score - b.score || a.index - b.index)
        .map((entry) => entry.item);
}
