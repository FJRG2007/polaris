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

/** A web server named by its own machine: what a program prints is about where
 *  it runs, never about the reader's computer. */
export function localAddress(url: string): { port: number; path: string } | null {
    if (!URL.canParse(url)) return null;
    const read = new URL(url);
    if (!["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "[::]"].includes(read.hostname))
        return null;
    return {
        port: Number(read.port || (read.protocol === "https:" ? 443 : 80)),
        path: `${read.pathname.slice(1)}${read.search}${read.hash}`
    };
}

export interface FileRef {
    readonly start: number;
    readonly end: number;
    readonly path: string;
    readonly line: number;
}

/** `path.ext:line`, with an optional column that is read past. */
const REFERENCE =
    /(?<![\w./@+-])((?:\.?\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z]\w{0,9}):(\d{1,7})(?::\d+)?/g;
/** Endings that make a bare `name.ext:80` a host and a port. */
const HOST_ENDINGS = /^[^/]+\.(?:com|net|org|io|dev|app|local)$/i;
/** Where a session's container keeps its checkout (lib/agents/session-runtime). */
const CHECKOUT = /^\/session\/(?:repo|repos\/[^/]+)\//;

/** The path inside the checkout, or null for one that is not in it. */
export function checkoutRelative(path: string): string | null {
    const inside = path.replace(CHECKOUT, "").replace(/^(?:\.\/)+/, "");
    if (inside.startsWith("/") || inside.split("/").includes("..")) return null;
    return inside || null;
}

export function fileRefsIn(line: string): readonly FileRef[] {
    const addresses = linksIn(line);
    return [...line.matchAll(REFERENCE)].flatMap((match) => {
        const start = match.index;
        const end = start + match[0].length;
        if (addresses.some((address) => start < address.end && end > address.start)) return [];
        const path = checkoutRelative(match[1]!);
        const at = Number(match[2]);
        return path && at > 0 && !HOST_ENDINGS.test(match[1]!)
            ? [{ start, end, path, line: at }]
            : [];
    });
}
