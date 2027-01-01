/**
 * What pages load from elsewhere: the scripts they run and the hosts they talk to.
 *
 * The edge asks the browser, by sending a policy that forbids everything and enforces
 * nothing: the page works as it did, and each script it runs is reported back. That
 * sees what a page really loads, including what one script adds later, which reading
 * the HTML does not.
 *
 * A report is written by whoever is at the other end, so nothing here is trusted
 * further than a line on a list: sizes, counts and shapes are bounded, and an entry says
 * how many different addresses it came from.
 */

import { z } from "zod";

/** Where the browser sends its reports, on the site's own address. */
export const PAGE_REPORT_PATH = "/__polaris/page-report";
/** Where Polaris reads what a guard gathered. */
export const PAGE_SCRIPTS_PATH = "/v1/page-scripts";

export const PAGE_REPORT_POLICY = `script-src 'none'; connect-src 'none'; report-uri ${PAGE_REPORT_PATH}`;

/** One page per site in this long carries the policy: a busy site is sampled, not
 *  doubled. */
export const PAGE_REPORT_EVERY_MS = 10_000;

/** What one site, and one guard, keep. */
const PER_SITE_MAX = 200;
const SITES_MAX = 1_000;
const URL_MAX = 400;
/** Enough to tell one visitor's browser add-on from what the site itself loads. */
const VISITORS_MAX = 3;

export const PAGE_LOAD_KINDS = ["script", "connection"] as const;
export type PageLoadKind = (typeof PAGE_LOAD_KINDS)[number];

export const pageLoadSchema = z.object({
    host: z.string().min(1).max(253),
    kind: z.enum(PAGE_LOAD_KINDS),
    url: z.string().min(1).max(URL_MAX),
    /** A page it was on. */
    page: z.string().max(URL_MAX),
    first: z.number().int(),
    last: z.number().int(),
    visitors: z.number().int().min(1).max(VISITORS_MAX)
});
export type PageLoad = z.infer<typeof pageLoadSchema>;

const reportSchema = z.object({
    "csp-report": z.object({
        "document-uri": z.string(),
        "blocked-uri": z.string(),
        "effective-directive": z.string().optional(),
        "violated-directive": z.string().optional()
    })
});

function address(text: string): URL | null {
    try {
        const url = new URL(text);
        return /^(https?|wss?):$/.test(url.protocol) ? url : null;
    } catch {
        return null;
    }
}

/**
 * What one report says was loaded, or null when it is nothing to list: the site's own
 * files, inline code, a browser add-on, or not a report. Queries are left out, since
 * they carry the visitor's own values.
 */
export function readPageReport(
    body: string,
    host: string
): Pick<PageLoad, "kind" | "url" | "page"> | null {
    let json: unknown;
    try {
        json = JSON.parse(body);
    } catch {
        return null;
    }
    const parsed = reportSchema.safeParse(json);
    if (!parsed.success) return null;
    const report = parsed.data["csp-report"];
    const loaded = address(report["blocked-uri"]);
    const page = address(report["document-uri"]);
    const own = host.toLowerCase().replace(/:\d+$/, "");
    if (!loaded || !page || page.hostname !== own || loaded.hostname === own) return null;
    const directive = report["effective-directive"] ?? report["violated-directive"] ?? "";
    const kind = directive.startsWith("script-src")
        ? "script"
        : directive.startsWith("connect-src")
          ? "connection"
          : null;
    if (!kind) return null;
    // A connection is about who is talked to; its paths are often ids.
    const url = kind === "script" ? `${loaded.origin}${loaded.pathname}` : loaded.origin;
    return url.length > URL_MAX ? null : { kind, url, page: page.pathname.slice(0, URL_MAX) };
}

export interface PageLoadLog {
    /** Whether this page should carry the policy. */
    due(host: string, now: number): boolean;
    /** `visitor` is the address it came from; only told apart from others, never given out. */
    add(host: string, body: string, visitor: string, now: number): void;
    list(): PageLoad[];
}

/** A guard's memory of what its sites load, bounded per site and in all. */
export function createPageLoadLog(): PageLoadLog {
    type Held = Omit<PageLoad, "visitors" | "host"> & { readonly from: Set<string> };
    const sites = new Map<string, { asked: number; readonly loads: Map<string, Held> }>();
    return {
        due(name, now) {
            const host = name.toLowerCase();
            const site = sites.get(host);
            if (site && now - site.asked < PAGE_REPORT_EVERY_MS) return false;
            if (site) site.asked = now;
            else {
                if (sites.size >= SITES_MAX) sites.delete(sites.keys().next().value ?? "");
                sites.set(host, { asked: now, loads: new Map() });
            }
            return true;
        },
        add(name, body, visitor, now) {
            const host = name.toLowerCase();
            // Only a site that was asked is listened to.
            const site = sites.get(host);
            const load = site ? readPageReport(body, host) : null;
            if (!site || !load) return;
            const key = `${load.kind} ${load.url}`;
            const held = site.loads.get(key);
            if (held) {
                held.last = now;
                if (held.from.size < VISITORS_MAX) held.from.add(visitor);
            } else if (site.loads.size < PER_SITE_MAX) {
                site.loads.set(key, { ...load, first: now, last: now, from: new Set([visitor]) });
            }
        },
        list: () =>
            [...sites].flatMap(([host, site]) =>
                [...site.loads.values()].map(({ from, ...load }) => ({
                    host,
                    ...load,
                    visitors: from.size
                }))
            )
    };
}
