/**
 * What a model's thinking says it is doing right now, in one line: the last
 * heading it wrote (OpenAI and Google title each part of a summary), else the
 * first sentence of its latest paragraph. Pure and client-safe.
 */

const LINE_MOST = 90;
const HEADING = /^(?:#{1,6}\s+(.+?)\s*#*|\*\*([^*]+)\*\*:?)$/;
/** The end of a first sentence, never a decimal, a file or an abbreviation. */
const SENTENCE = /^(.{12,}?[.!?:\u3002\uff01\uff1f])(?:\s|$)/su;

function plain(text: string): string {
    return text
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/^\s*(?:[-+>]|\d+[.)])\s+/gm, "")
        .replace(/[*`]+/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

function fit(text: string): string | null {
    const line = plain(text).replace(/[.:\u3002]+$/, "");
    if (!line) return null;
    if (line.length <= LINE_MOST) return line;
    const cut = line.slice(0, LINE_MOST - 3);
    const space = cut.lastIndexOf(" ");
    return `${cut.slice(0, space > LINE_MOST / 2 ? space : undefined).trimEnd()}...`;
}

const HEADINGS = /^[ \t]*(?:#{1,6}[ \t].+|\*\*[^*\n]+\*\*:?)[ \t]*$/gm;

export const withoutHeadings = (text: string): string => text.replace(HEADINGS, "").trim();

/** Null until something whole was written: a line that grew letter by letter
 *  would only flicker. */
export function thoughtLine(text: string): string | null {
    const paragraphs = text
        // A heading stands alone even with its text on the very next line.
        .replace(HEADINGS, "\n$&\n")
        .split(/\n\s*\n/)
        .map((each) => each.trim())
        .filter(Boolean);
    let sentence: string | null = null;
    for (let at = paragraphs.length - 1; at >= 0; at--) {
        const paragraph = paragraphs[at]!;
        const heading = HEADING.exec(paragraph);
        if (heading) return fit(heading[1] ?? heading[2]!) ?? sentence;
        if (sentence) continue;
        const last = at === paragraphs.length - 1;
        const whole = SENTENCE.exec(paragraph)?.[1] ?? (last ? null : paragraph);
        if (whole) sentence = fit(whole);
    }
    return sentence;
}

export interface JoinedPart<T> {
    /** The first part of the run. */
    readonly part: T;
    /** The run's thinking; null for anything that is not thinking. */
    readonly text: string | null;
    readonly parts: readonly T[];
}

/**
 * The parts with each run of thinking as one entry holding its words, and
 * thinking that came with none left out: it would open onto nothing, and it
 * would keep the steps around it from folding together.
 */
export function joinThoughts<T>(
    parts: readonly T[],
    thoughtOf: (part: T) => string | null
): JoinedPart<T>[] {
    const joined: JoinedPart<T>[] = [];
    for (const part of parts) {
        const text = thoughtOf(part);
        const last = joined.at(-1);
        if (text === null) joined.push({ part, text, parts: [part] });
        else if (!text.trim()) continue;
        else if (last && last.text !== null)
            joined[joined.length - 1] = {
                ...last,
                text: `${last.text.trimEnd()}\n\n${text}`,
                parts: [...last.parts, part]
            };
        else joined.push({ part, text, parts: [part] });
    }
    return joined;
}
