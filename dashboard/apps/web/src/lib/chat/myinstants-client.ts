/**
 * Asking MyInstants for sounds, from this server.
 *
 * The browser never talks to MyInstants: the reader's address stays here, and
 * a call never depends on their site. A sound somebody picks is fetched once,
 * cut in their browser like any upload and stored as an ordinary soundboard
 * sound, so it is served from Polaris like every other one.
 *
 * In this order:
 *
 * - **The official API** (`/api/v1/instants/`), with no key or with the one an
 *   administrator connected (Integrations > MyInstants). Anonymous use is 100
 *   requests a day, a key 100 an hour. MyInstants documents only that a key
 *   exists, not how it is sent; it is sent the way Django REST framework - which
 *   the API is - reads one, `Authorization: Token <key>`.
 * - **The public pages**, when the API is out of allowance or does not answer:
 *   the search page (`/en/search/?name=`), which robots.txt allows, read with a
 *   real HTML parser. An instant's own page is read for its "Download MP3" link
 *   only when somebody previews or picks that result, never for every row.
 *
 * Kept light on purpose: a search is remembered in memory for a few minutes and
 * shared by everybody here, the same search asked twice at once is one request,
 * and nothing about the reader travels with it. Nothing is written anywhere -
 * their terms forbid keeping a copy of their catalog - except the one sound
 * somebody chose to import.
 *
 * Every request goes through the guarded fetch (`lib/safe-fetch.ts`) and every
 * redirect is followed by hand, only ever to https on MyInstants' own host.
 *
 * Server-only.
 */

import { coalescer } from "@/lib/coalesce";
import { setBounded } from "@/lib/bounded-map";
import { MAX_SOURCE_BYTES } from "./soundboard";
import { parseDocument, DomUtils } from "htmlparser2";
import { internetOffline } from "@/lib/offline/outbound-lookup";
import { configuredRequest, readCapped } from "@/lib/safe-fetch";
import { getIntegrationSecret, getIntegrationState } from "@/lib/integration-service";
import * as mi from "./myinstants";

/** The integration row an administrator's key is kept in, encrypted. */
export const MYINSTANTS_INTEGRATION = "myinstants";

/** Who is asking: what it is, and nothing about who is using it. */
const USER_AGENT = "Polaris/1.0 (self-hosted workspace; soundboard)";

/** A search answer is reused this long. Short: it is their catalog, not ours. */
const SEARCH_TTL_MS = 5 * 60 * 1000;
const MAX_SEARCHES = 300;
/** Where each handed-out slug's file is, so a pick does not ask again. */
const MAX_KNOWN = 2000;
const PAGE_BYTES = 2 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 8000;
const SOUND_TIMEOUT_MS = 20_000;
const MAX_HOPS = 3;
/** The most results read off one page. */
const MAX_RESULTS = 60;
/** The public list of what is popular now, which robots.txt allows. */
const POPULAR_PATH = "/en/index/us/";
/** Fewer results than this on a popular page is its last one. */
const POPULAR_FULL_PAGE = 20;
/** How long the API is left alone after it refuses a request with no key.
 *  MyInstants stopped answering anonymous API calls (401) in December 2026;
 *  the public pages still answer, so asking the API first only cost a round trip. */
const API_REFUSED_MS = 60 * 60 * 1000;

export class MyInstantsError extends Error {
    constructor(
        readonly reason: mi.MyInstantsFailure,
        /** The status MyInstants answered with, when it answered at all. */
        readonly status?: number
    ) {
        super(`MyInstants: ${reason}${status ? ` (${status})` : ""}`);
        this.name = "MyInstantsError";
    }
}

/** One request, as `configuredRequest` makes it. A stand-in in the tests. */
export type MyInstantsRequest = (
    address: string,
    init: { headers: Record<string, string>; timeoutMs: number }
) => Promise<Response>;

const guardedRequest: MyInstantsRequest = (address, init) =>
    configuredRequest(address, init, { allowPrivate: false });

/** The key an administrator connected, or none. */
async function storedKey(): Promise<string> {
    const state = await getIntegrationState(MYINSTANTS_INTEGRATION).catch(() => null);
    if (!state?.enabled) return "";
    return (await getIntegrationSecret(MYINSTANTS_INTEGRATION).catch(() => null)) ?? "";
}

/** What an imported sound is: its file, and what to credit it as. */
export interface MyInstantsSound {
    readonly title: string;
    readonly sourceUrl: string;
    readonly mime: string;
    readonly bytes: Uint8Array;
}

export interface MyInstantsClient {
    /** An empty query is the popular list, page by page. */
    search(query: string, page: number): Promise<mi.MyInstantsPage>;
    /** The file behind a search result or a pasted link, and its credit. */
    sound(pick: { slug?: string; link?: string }): Promise<MyInstantsSound>;
}

function isAllowed(url: URL): boolean {
    return url.protocol === "https:" && (url.hostname === "www.myinstants.com" || url.hostname === "myinstants.com") && !url.port && !url.username;
}

export function createMyInstantsClient(
    options: {
        request?: MyInstantsRequest;
        key?: () => Promise<string>;
        offline?: () => boolean;
    } = {}
): MyInstantsClient {
    const request = options.request ?? guardedRequest;
    const key = options.key ?? storedKey;
    const offline = options.offline ?? internetOffline;
    const searches = coalescer<mi.MyInstantsPage>({ ttlMs: SEARCH_TTL_MS, maxKeys: MAX_SEARCHES });
    const known = new Map<string, { name: string; mediaUrl: string }>();
    let apiRefusedUntil = 0;

    /** One answer from MyInstants, redirects followed by hand on their host only. */
    async function get(
        address: string,
        accept: string,
        maxBytes: number,
        timeoutMs: number,
        authorization?: string
    ): Promise<{ type: string; bytes: Uint8Array }> {
        let url = new URL(address);
        for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
            if (!isAllowed(url)) throw new MyInstantsError("unavailable");
            if (offline()) throw new MyInstantsError("offline");
            let response: Response;
            try {
                response = await request(url.href, {
                    headers: {
                        accept,
                        "user-agent": USER_AGENT,
                        ...(authorization ? { authorization } : {})
                    },
                    timeoutMs
                });
            } catch (caught) {
                if (offline()) throw new MyInstantsError("offline");
                // Kept server-side only: which of their addresses failed and how,
                // so a refusal on screen can be traced without guessing.
                console.warn(`MyInstants ${url.pathname} failed: ${caught instanceof Error ? caught.message : "no answer"}`);
                throw new MyInstantsError("unavailable");
            }
            if (response.status >= 300 && response.status < 400) {
                const next = response.headers.get("location");
                await response.body?.cancel().catch(() => undefined);
                if (!next) throw new MyInstantsError("unavailable");
                url = new URL(next, url);
                continue;
            }
            if (response.status === 429) throw new MyInstantsError("quota", 429);
            if (response.status === 404) throw new MyInstantsError("notFound", 404);
            if (!response.ok) {
                await response.body?.cancel().catch(() => undefined);
                if (!url.pathname.startsWith("/api/")) console.warn(`MyInstants ${url.pathname} answered ${response.status}`);
                throw new MyInstantsError("unavailable", response.status);
            }
            const declared = Number(response.headers.get("content-length") ?? "0");
            if (declared > maxBytes) throw new MyInstantsError("tooLarge");
            const bytes = await readCapped(response as never, maxBytes).catch(() => null);
            if (!bytes) throw new MyInstantsError(declared ? "unavailable" : "tooLarge");
            const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
            return { type, bytes };
        }
        throw new MyInstantsError("unavailable");
    }

    async function getJson(address: string): Promise<unknown> {
        const token = await key();
        if (!token && Date.now() < apiRefusedUntil) throw new MyInstantsError("unavailable");
        const answer = await get(address, "application/json", PAGE_BYTES, PAGE_TIMEOUT_MS, token ? `Token ${token}` : undefined).catch(
            (caught: unknown) => {
                const status = caught instanceof MyInstantsError ? caught.status : undefined;
                if (!token && (status === 401 || status === 403)) apiRefusedUntil = Date.now() + API_REFUSED_MS;
                throw caught;
            }
        );
        try {
            return JSON.parse(new TextDecoder().decode(answer.bytes)) as unknown;
        } catch {
            throw new MyInstantsError("unavailable");
        }
    }

    async function getPage(address: string): Promise<string> {
        const answer = await get(address, "text/html,application/xhtml+xml", PAGE_BYTES, PAGE_TIMEOUT_MS);
        return new TextDecoder().decode(answer.bytes);
    }

    function remember(slug: string, name: string, mediaUrl: string): void {
        setBounded(known, slug, { name, mediaUrl }, { maxEntries: MAX_KNOWN });
    }

    async function fromApi(query: string, page: number): Promise<mi.MyInstantsPage> {
        const url = new URL(`${mi.MYINSTANTS_ORIGIN}/api/v1/instants/`);
        if (query) url.searchParams.set("name", query);
        url.searchParams.set("page", String(page));
        const list = mi.apiListSchema.safeParse(await getJson(url.href));
        if (!list.success) throw new MyInstantsError("unavailable");
        const results: mi.MyInstantsResult[] = [];
        for (const raw of list.data.results.slice(0, MAX_RESULTS)) {
            const instant = mi.instantFromApi(raw);
            if (!instant || results.some((one) => one.slug === instant.result.slug)) continue;
            remember(instant.result.slug, instant.result.name, instant.mediaUrl);
            results.push(instant.result);
        }
        return { results, hasMore: Boolean(list.data.next) };
    }

    async function fromSearchPage(query: string): Promise<mi.MyInstantsPage> {
        const url = new URL(`${mi.MYINSTANTS_ORIGIN}/en/search/`);
        url.searchParams.set("name", query);
        return { results: parseSearchPage(await getPage(url.href)), hasMore: false };
    }

    /** What is popular now: the public front page, a page at a time. */
    async function fromPopularPage(page: number): Promise<mi.MyInstantsPage> {
        const url = new URL(`${mi.MYINSTANTS_ORIGIN}${POPULAR_PATH}`);
        if (page > 1) url.searchParams.set("page", String(page));
        const results = parseSearchPage(await getPage(url.href));
        return { results, hasMore: results.length >= POPULAR_FULL_PAGE && page < mi.MYINSTANTS_PAGE_MAX };
    }

    return {
        search(query, page) {
            if (!query) {
                // The popular list is the page people browse; the API's own
                // unfiltered list (oldest first) stands in when it does not answer.
                return searches.run(`${page}:`, async () => {
                    try {
                        return await fromPopularPage(page);
                    } catch (caught) {
                        if (caught instanceof MyInstantsError && caught.reason === "offline") throw caught;
                        return await fromApi("", page);
                    }
                });
            }
            return searches.run(`${page}:${query.toLowerCase()}`, async () => {
                try {
                    return await fromApi(query, page);
                } catch (caught) {
                    const reason = caught instanceof MyInstantsError ? caught.reason : "unavailable";
                    if (reason === "offline") throw caught;
                    // The public page has one page of results; past it there is
                    // nothing more to offer from there.
                    if (page > 1) return { results: [], hasMore: false };
                    try {
                        return await fromSearchPage(query);
                    } catch (fallback) {
                        // Nothing by that name is an empty search, not a fault
                        // (BUG-0326): either source saying "not found" means no results.
                        const second = fallback instanceof MyInstantsError ? fallback.reason : "unavailable";
                        if (reason === "notFound" || second === "notFound") return { results: [], hasMore: false };
                        throw new MyInstantsError(reason);
                    }
                }
            });
        },

        async sound(pick) {
            let title: string;
            let sourceUrl: string;
            let mediaUrl: string;
            const link = pick.link === undefined ? null : mi.parseMyInstantsLink(pick.link);
            if (link?.kind === "media") {
                mediaUrl = link.url;
                sourceUrl = link.url;
                title = mi.titleFromMediaUrl(link.url);
            } else {
                const slug = link?.kind === "instant" ? link.slug : pick.slug?.toLowerCase();
                if (!slug || !mi.isMyInstantsSlug(slug)) throw new MyInstantsError("notFound");
                sourceUrl = mi.instantPageUrl(slug);
                const found = known.get(slug) ?? (await locate(slug));
                mediaUrl = found.mediaUrl;
                title = found.name;
            }
            const file = await get(mediaUrl, "audio/mpeg,audio/*;q=0.9", MAX_SOURCE_BYTES, SOUND_TIMEOUT_MS);
            if (file.type && !file.type.startsWith("audio/") && file.type !== "application/octet-stream") {
                throw new MyInstantsError("notAudio");
            }
            return { title: title || mi.titleFromMediaUrl(mediaUrl), sourceUrl, mime: file.type || "audio/mpeg", bytes: file.bytes };
        }
    };

    /** Where one instant's file is: the API's detail, or its page when the API
     *  cannot answer. */
    async function locate(slug: string): Promise<{ name: string; mediaUrl: string }> {
        try {
            const instant = mi.instantFromApi(await getJson(`${mi.MYINSTANTS_ORIGIN}/api/v1/instants/${slug}/`));
            if (!instant) throw new MyInstantsError("unavailable");
            remember(slug, instant.result.name, instant.mediaUrl);
            return { name: instant.result.name, mediaUrl: instant.mediaUrl };
        } catch (caught) {
            const reason = caught instanceof MyInstantsError ? caught.reason : "unavailable";
            if (reason === "offline") throw caught;
            const found = parseInstantPage(await getPage(mi.instantPageUrl(slug)).catch(() => {
                throw new MyInstantsError(reason === "notFound" ? "notFound" : reason);
            }));
            if (!found) throw new MyInstantsError("notFound");
            const name = found.title || slug;
            remember(slug, name, found.mediaUrl);
            return { name, mediaUrl: found.mediaUrl };
        }
    }
}

/** An element as the parser hands it over. */
type Element = Parameters<typeof DomUtils.getAttributeValue>[0];

function hasClass(element: Element, name: string): boolean {
    return (DomUtils.getAttributeValue(element, "class") ?? "").split(/\s+/).includes(name);
}

/** The results on MyInstants' public search page: each instant's link and name. */
export function parseSearchPage(html: string): mi.MyInstantsResult[] {
    const document = parseDocument(html);
    const links = DomUtils.findAll(
        (element) => element.name === "a" && hasClass(element, "instant-link"),
        document.children
    );
    const results: mi.MyInstantsResult[] = [];
    for (const element of links) {
        const href = DomUtils.getAttributeValue(element, "href") ?? "";
        const link = mi.parseMyInstantsLink(new URL(href, mi.MYINSTANTS_ORIGIN).href);
        const name = mi.cleanTitle(DomUtils.textContent(element));
        if (link?.kind !== "instant" || !name) continue;
        if (results.some((one) => one.slug === link.slug)) continue;
        results.push({ slug: link.slug, name, sourceUrl: mi.instantPageUrl(link.slug) });
        if (results.length >= MAX_RESULTS) break;
    }
    return results;
}

/** An instant's page: its title and the file its "Download MP3" link names. */
export function parseInstantPage(html: string): { title: string; mediaUrl: string } | null {
    const document = parseDocument(html);
    const download = DomUtils.findAll(
        (element) => element.name === "a" && DomUtils.hasAttrib(element, "download"),
        document.children
    )
        .map((element) => mi.myInstantsMediaUrl(DomUtils.getAttributeValue(element, "href") ?? "", mi.MYINSTANTS_ORIGIN))
        .find((url): url is string => url !== null);
    if (!download) return null;
    const heading = DomUtils.findOne(
        (element) => element.name === "h1" && DomUtils.getAttributeValue(element, "id") === "instant-page-title",
        document.children
    );
    return { title: heading ? mi.cleanTitle(DomUtils.textContent(heading)) : "", mediaUrl: download };
}

let shared: MyInstantsClient | null = null;

/** The one client this server uses, so every reader shares its memory. */
export function myInstants(): MyInstantsClient {
    shared ??= createMyInstantsClient();
    return shared;
}
