/**
 * Whether a request is somebody reading a page, decided from what the edge logged.
 *
 * A browser asks for far more than the pages a person visits: Next.js prefetches the
 * route of every link that scrolls into view (an `_rsc` request that the server
 * answers with a 200), the page manifest follows every document, and a service
 * worker or an icon is fetched on its own. None of that is a visit. A view is a
 * top-level document navigation; a route change inside a page is reported by the
 * tracker, which sees the address change, not the prefetch.
 *
 * The header checks apply only when the edge kept the header, so a log written
 * before the edge learned to keep them is judged by the path alone.
 */

/** Requests that are not a page, by extension. */
const ASSET_EXTENSIONS =
    /\.(?:css|js|mjs|map|png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|pdf|zip|gz|txt|xml|json|wasm|webmanifest|manifest|rss|atom|ics|csv|webp|apng|heic)$/i;

/** Paths that are machinery rather than content. */
const IGNORED_PREFIXES = ["/_next/", "/__nextjs", "/api/", "/.well-known/", "/cdn-cgi/", "/_vercel/", "/_static/"];

/** Whether a path (with or without its query) can be a page at all. */
export function isPagePath(path: string): boolean {
    const [clean = "/", query = ""] = path.split("#")[0]!.split("?", 2);
    if (ASSET_EXTENSIONS.test(clean)) return false;
    if (IGNORED_PREFIXES.some((prefix) => clean.startsWith(prefix))) return false;
    if (/(?:^|&)_rsc(?:=|&|$)/.test(query)) return false;
    return true;
}

export interface PageRequest {
    readonly method: string;
    readonly path: string;
    readonly status: number;
    /** Lower-cased header name to value, for whichever of them the edge kept. */
    readonly headers?: { readonly [name: string]: string } | null;
}

/** Whether the request is a page view. */
export function isPageView(request: PageRequest): boolean {
    if (request.method !== "GET") return false;
    // A redirect is not a page read; the page it leads to is logged separately. A
    // 404 is not either - it is the firewall's business, and counting it would put
    // every scanner's wordlist in the top pages.
    if (request.status < 200 || request.status >= 300) return false;
    if (!isPagePath(request.path)) return false;

    const headers = request.headers ?? {};
    const dest = headers["sec-fetch-dest"];
    if (dest !== undefined && dest !== "document") return false;
    const mode = headers["sec-fetch-mode"];
    if (mode !== undefined && mode !== "navigate") return false;
    if (/prefetch|prerender/i.test(`${headers["purpose"] ?? ""} ${headers["sec-purpose"] ?? ""}`)) return false;
    if (headers["next-router-prefetch"] === "1" || headers["rsc"] === "1") return false;
    const accept = headers["accept"];
    if (accept !== undefined && dest === undefined && !/text\/html|application\/xhtml/i.test(accept)) return false;
    const type = headers["content-type"];
    if (type !== undefined && !/^\s*(?:text\/html|application\/xhtml)/i.test(type)) return false;
    return true;
}
