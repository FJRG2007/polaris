/** A message cut where the code it fences begins and ends. */

export type FencedRun =
    | { readonly code: false; readonly text: string }
    | { readonly code: true; readonly text: string; readonly language: string | null };

/** Each fence on lines of its own, closed by one at least as long. */
const FENCE = /^(`{3,})([\w+#.-]*)[^\n`]*\n([\s\S]*?)(?:^|\n)\1`*[ \t]*$/gm;

export function fencedRuns(text: string): FencedRun[] {
    const runs: FencedRun[] = [];
    let from = 0;
    /** The words between two fences, without the line breaks that only separate them. */
    const words = (to: number): void => {
        let between = text.slice(from, to);
        if (from > 0) between = between.replace(/^\s*\n/, "");
        if (to < text.length) between = between.replace(/\n\s*$/, "");
        if (between.trim()) runs.push({ code: false, text: between });
    };
    for (const found of text.matchAll(FENCE)) {
        words(found.index);
        runs.push({ code: true, text: found[3] ?? "", language: found[2] || null });
        from = found.index + found[0].length;
    }
    if (from === 0) return [{ code: false, text }];
    words(text.length);
    return runs;
}
