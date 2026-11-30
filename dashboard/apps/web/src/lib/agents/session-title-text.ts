/**
 * The title a Code session carries until its model title arrives, read from
 * the prompt it was started with. Pure, and shared by the browser (the title
 * sent when the session starts) and the server (`session-title.ts`, which
 * replaces it after the first turn).
 *
 * A prompt's first line is often not words: a pasted table opens with
 * "┌──────┬──────┐", a Markdown table with "|---|---|", a log with a fence.
 * Those lines are skipped, and Markdown and box-drawing marks are taken out of
 * the line that is kept, so the sidebar shows what the prompt is about.
 */

/** How long a title may be in the sidebar. */
export const SESSION_TITLE_MAX = 80;

/** Box drawing and block elements (U+2500-U+259F). */
const BOX = /[\u2500-\u259F]/gu;
const HAS_BOX = /[\u2500-\u259F]/u;
/** A line that is only a border: dashes, pipes, colons, pluses, equals. */
const BORDER_ONLY = /^[\s|+\-=:_~*#>`.]*$/u;

function cut(text: string): string {
    return text.length > SESSION_TITLE_MAX ? `${text.slice(0, SESSION_TITLE_MAX - 3).trimEnd()}...` : text;
}

/** A line with its Markdown and box-drawing marks taken out, whitespace collapsed. */
function plain(line: string): string {
    return line
        .replace(BOX, " ")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
        .replace(/<\/?[A-Za-z][^>]*>/gu, " ")
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/u, "")
        .replace(/(\*\*|__|`+)/gu, "")
        .replace(/\s*\|\s*/gu, " ")
        .replace(/\s+/gu, " ")
        .trim();
}

/** Whether a line is a table row or border rather than prose. */
function tabular(line: string): boolean {
    return HAS_BOX.test(line) || /^\s*\|/u.test(line) || BORDER_ONLY.test(line);
}

/**
 * The first line of the prompt that reads as words, cleaned and cut to fit:
 * prose before a table's cells, nothing from inside a code fence. Empty when
 * the prompt has no words at all.
 */
export function promptTitle(prompt: string): string {
    const lines = prompt.split(/\r?\n/u);
    const prose: string[] = [];
    const cells: string[] = [];
    let fenced = false;
    for (const line of lines) {
        if (/^\s*(```|~~~)/u.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) continue;
        const table = tabular(line);
        const text = plain(line);
        if (!/[\p{L}\p{N}]/u.test(text)) continue;
        (table ? cells : prose).push(text);
        if (!table) break;
    }
    return cut(prose[0] ?? cells[0] ?? "");
}

/** The title the browser gave a session before `promptTitle`: the prompt's
 *  first line as it stands. Kept to recognize those titles as placeholders. */
export function firstLineTitle(prompt: string): string {
    return cut(prompt.trim().split(/\r?\n/u, 1)[0]?.trim() ?? "");
}

/** Whether a session's title is still the one its prompt gave it, so a model
 *  title may replace it. A title somebody chose is never one of these. */
export function isPromptTitle(title: string, prompt: string): boolean {
    const current = title.trim();
    return current === "" || current === firstLineTitle(prompt) || current === promptTitle(prompt);
}
