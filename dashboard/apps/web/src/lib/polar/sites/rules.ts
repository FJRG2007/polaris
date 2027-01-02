/**
 * The pure half of published sites: the limits, who may open one, the address,
 * what is taken out of a model's reply, and the headers a page is served with.
 * No I/O, so every rule is asserted in a test and the browser can share it.
 */

import { z } from "zod";

export const SITE_AUDIENCES = ["private", "people", "organization", "public"] as const;
export type SiteAudience = (typeof SITE_AUDIENCES)[number];

export const SITE_HTML_MAX = 400_000;
export const SITE_SOURCE_MAX = 60_000;
export const SITE_REQUEST_MAX = 2_000;
export const SITE_TITLE_MAX = 120;
export const SITE_VERSIONS_KEPT = 30;
export const SITE_PEOPLE_MAX = 50;
export const SITES_MAX = 100;

/**
 * A page runs with an origin of its own (`sandbox` without
 * `allow-same-origin`): it cannot read Polaris's cookies or storage, and
 * `connect-src 'none'` keeps it from calling anything.
 */
export const SITE_CSP = [
    "sandbox allow-scripts allow-popups",
    "default-src 'none'",
    "script-src 'unsafe-inline' https:",
    "style-src 'unsafe-inline' https:",
    "img-src data: blob: https:",
    "font-src data: https:",
    "media-src data: blob: https:",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'"
].join("; ");

export const siteCreateSchema = z.object({
    source: z.string().trim().min(1).max(SITE_SOURCE_MAX),
    request: z.string().trim().max(SITE_REQUEST_MAX).default("")
});

export const siteChangeSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("edit"), request: z.string().trim().min(1).max(SITE_REQUEST_MAX) }),
    z.object({ action: z.literal("restore"), version: z.number().int().min(1) }),
    z.object({
        action: z.literal("publish"),
        audience: z.enum(SITE_AUDIENCES),
        people: z.array(z.string().uuid()).max(SITE_PEOPLE_MAX).default([]),
        remixable: z.boolean().default(false),
        /** Said by the person on the screen; anybody may open it only with it. */
        confirmPublic: z.boolean().default(false)
    }),
    z.object({ action: z.literal("takedown") })
]);

export interface SiteViewer {
    readonly owner: boolean;
    readonly signedIn: boolean;
    readonly invited: boolean;
    readonly sharesOrganization: boolean;
}

/** Whether somebody may open the published page. A draft is its owner's alone. */
export function mayOpenSite(
    site: { audience: string; publishedVersion: number | null },
    viewer: SiteViewer
): boolean {
    if (viewer.owner) return true;
    if (site.publishedVersion === null) return false;
    if (site.audience === "public") return true;
    if (!viewer.signedIn) return false;
    if (site.audience === "people") return viewer.invited;
    if (site.audience === "organization") return viewer.sharesOrganization;
    return false;
}

/** A readable address with a random tail, so it cannot be guessed from the title. */
export function siteSlug(title: string, tail: string): string {
    const words = title
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
        .replace(/-+$/, "");
    return `${words || "site"}-${tail}`;
}

/** The document in a model's reply, without its fence or chatter; null when none. */
export function siteDocument(reply: string): string | null {
    const start = reply.search(/<!doctype html|<html[\s>]/i);
    const end = reply.toLowerCase().lastIndexOf("</html>");
    if (start < 0 || end < start) return null;
    const html = reply.slice(start, end + "</html>".length);
    return html.length <= SITE_HTML_MAX ? html : null;
}

export function siteTitle(html: string): string {
    const raw = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? "";
    return raw
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, SITE_TITLE_MAX);
}
