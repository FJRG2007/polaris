/** The web addresses in a line of terminal output. Only http and https: what a
 *  program prints is not trusted to start anything else. */

export interface TerminalLink {
    /** Where it starts in the line, and where it ends (not included). */
    readonly start: number;
    readonly end: number;
    readonly url: string;
}

const ADDRESS = /https?:\/\/[^\s"'`<>\\^{}|]+/gi;
/** What ends a sentence rather than an address. */
const TRAILING = /[.,;:!?]$/;

/** A closing bracket belongs to the address only when the address opened it. */
function unopened(url: string): boolean {
    const close = url.at(-1)!;
    const open = close === ")" ? "(" : close === "]" ? "[" : null;
    return open !== null && url.split(close).length > url.split(open).length;
}

export function linksIn(line: string): readonly TerminalLink[] {
    return [...line.matchAll(ADDRESS)].flatMap((match) => {
        let url = match[0];
        while (TRAILING.test(url) || unopened(url)) url = url.slice(0, -1);
        return URL.canParse(url)
            ? [{ start: match.index, end: match.index + url.length, url }]
            : [];
    });
}
