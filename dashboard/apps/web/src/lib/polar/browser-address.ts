/**
 * What somebody typed in the session browser's address bar: an address, or
 * words to search for with the engine they chose. Pure.
 */

export const SEARCH_ENGINES = ["duckduckgo", "google", "bing", "off"] as const;

export type SearchEngine = (typeof SEARCH_ENGINES)[number];

export const ENGINE_KEY = "polaris.browser.engine";

const QUERY: Readonly<Record<Exclude<SearchEngine, "off">, string>> = {
    duckduckgo: "https://duckduckgo.com/?q=",
    google: "https://www.google.com/search?q=",
    bing: "https://www.bing.com/search?q="
};

export function engineOf(stored: string | null): SearchEngine {
    return SEARCH_ENGINES.find((engine) => engine === stored) ?? "duckduckgo";
}

function isAddress(text: string): boolean {
    return (
        !/\s/.test(text) &&
        (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ||
            /^localhost([:/?#]|$)/i.test(text) ||
            /^[^/?#]+(\.[^./?#]+|:\d+)([/?#]|$)/.test(text))
    );
}

/** An address typed where file names are too: only one with a web scheme, a
 *  port or `www.`, so `page.tsx` is never taken for a site. */
export function isPlainAddress(text: string): boolean {
    return (
        !/\s/.test(text) &&
        (/^https?:\/\/./i.test(text) ||
            /^localhost([:/?#]|$)/i.test(text) ||
            /^www\../i.test(text) ||
            /^[\w.-]+:\d+([/?#]|$)/.test(text))
    );
}

/** A scheme, a dotted host, `localhost` or a port makes it an address; with no
 *  engine everything stays one, as it did. */
export function addressToOpen(typed: string, engine: SearchEngine): string {
    const text = typed.trim();
    if (!text || engine === "off") return text;
    return isAddress(text) ? text : `${QUERY[engine]}${encodeURIComponent(text)}`;
}
