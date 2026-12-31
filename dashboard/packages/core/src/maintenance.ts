/**
 * A service taken off the air on purpose, and what its visitors read meanwhile.
 *
 * The edge guard answers in the service's place, so the page is there whether its
 * container is running or not, and the addresses let through still reach the real
 * thing. It answers 503 with a time to come back when there is one, which is what
 * keeps a search engine from dropping the pages. A planned end needs nobody to be
 * there: past it the guard simply lets everyone through again.
 *
 * The same words can be given for when the service falls over by itself
 * (`downPagePath`): that page is Traefik's error page, which reaches the guard with
 * nothing but a path, so the words travel in it.
 *
 * Everything here ends up in a header or a path of a Traefik file, encoded, never as
 * the text itself.
 */

import { z } from "zod";
import { ipAllowed } from "./cidr.js";
import { cidrOrIp } from "./schemas/link-rules.js";
import { edgePage, edgeText } from "./edge-page.js";
import { VACANT_DOWN_PATH } from "./vacant-page.js";
import { fillBlockCopy, wafBlockLocale } from "./waf-block-cause.js";

export const PAGE_TITLE_MAX = 80;
export const PAGE_MESSAGE_MAX = 400;
export const MAINTENANCE_ALLOW_MAX = 50;

/** What the visitor's page says. Empty is Polaris's own wording. */
export const servicePageSchema = z.object({
    title: z.string().trim().max(PAGE_TITLE_MAX).default(""),
    message: z.string().trim().max(PAGE_MESSAGE_MAX).default("")
});
export type ServicePage = z.infer<typeof servicePageSchema>;

export const serviceMaintenanceSchema = servicePageSchema.extend({
    enabled: z.boolean().default(false),
    /** When it ends by itself; null until somebody ends it. */
    until: z.string().datetime().nullable().default(null),
    /** Addresses and ranges that still reach the service. */
    allow: z.array(cidrOrIp).max(MAINTENANCE_ALLOW_MAX).default([])
});
export type ServiceMaintenance = z.infer<typeof serviceMaintenanceSchema>;

export const NO_MAINTENANCE: ServiceMaintenance = serviceMaintenanceSchema.parse({});
export const NO_PAGE: ServicePage = servicePageSchema.parse({});

/** Whether visitors are being turned away right now. */
export function maintenanceActive(maintenance: ServiceMaintenance, now: number): boolean {
    if (!maintenance.enabled) return false;
    return maintenance.until === null || Date.parse(maintenance.until) > now;
}

/* -------------------------------------------------------------------------- */
/* In the guard's rule                                                         */
/* -------------------------------------------------------------------------- */

/** What the guard is told: the words, the end in unix seconds, who gets through. */
export interface GuardMaintenance extends ServicePage {
    readonly until?: number;
    readonly allow: readonly string[];
}

/** A service's maintenance as its route carries it, or nothing when it is over. */
export function guardMaintenance(
    maintenance: ServiceMaintenance,
    now: number
): GuardMaintenance | undefined {
    if (!maintenanceActive(maintenance, now)) return undefined;
    return {
        title: maintenance.title,
        message: maintenance.message,
        allow: maintenance.allow,
        ...(maintenance.until ? { until: Math.floor(Date.parse(maintenance.until) / 1000) } : {})
    };
}

/** The short form the rule header carries. */
export function encodeMaintenance(value: GuardMaintenance): Record<string, unknown> {
    return {
        ...(value.title ? { t: value.title } : {}),
        ...(value.message ? { m: value.message } : {}),
        ...(value.until ? { u: value.until } : {}),
        ...(value.allow.length > 0 ? { a: value.allow } : {})
    };
}

/** Read back in the guard. An unreadable part costs that part: the service was taken
 *  down on purpose, and showing it to everyone is the one wrong answer. */
export function decodeMaintenance(raw: unknown): GuardMaintenance | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const value = raw as Record<string, unknown>;
    const text = (part: unknown, max: number) =>
        typeof part === "string" ? part.trim().slice(0, max) : "";
    return {
        title: text(value.t, PAGE_TITLE_MAX),
        message: text(value.m, PAGE_MESSAGE_MAX),
        allow: (Array.isArray(value.a) ? value.a : [])
            .filter((entry) => cidrOrIp.safeParse(entry).success)
            .slice(0, MAINTENANCE_ALLOW_MAX) as string[],
        ...(typeof value.u === "number" && Number.isFinite(value.u) ? { until: value.u } : {})
    };
}

/** Whether this visitor is turned away, at `now` in unix seconds. */
export function heldByMaintenance(
    maintenance: GuardMaintenance | undefined,
    ip: string | null,
    now: number
): maintenance is GuardMaintenance {
    if (!maintenance) return false;
    if (maintenance.until !== undefined && maintenance.until <= now) return false;
    return !(ip && maintenance.allow.length > 0 && ipAllowed(ip, maintenance.allow));
}

/* -------------------------------------------------------------------------- */
/* The page                                                                    */
/* -------------------------------------------------------------------------- */

interface Copy {
    readonly badge: string;
    readonly heading: string;
    readonly lead: string;
    readonly thisSite: string;
    readonly when: string;
    readonly at: string;
    readonly soon: string;
    readonly reference: string;
    readonly servedBy: string;
}

const EN: Copy = {
    badge: "Maintenance",
    heading: "We will be right back",
    lead: "{host} is down for maintenance.",
    thisSite: "This site",
    when: "When does it come back?",
    at: "It is expected back at {at}. This page opens the site by itself.",
    soon: "Shortly. This page opens the site by itself as soon as it is back.",
    reference: "Reference ID",
    servedBy: "Served by Polaris"
};

const ES: Copy = {
    badge: "Mantenimiento",
    heading: "Volvemos enseguida",
    lead: "{host} está en mantenimiento.",
    thisSite: "Este sitio",
    when: "¿Cuándo vuelve?",
    at: "Se espera de vuelta el {at}. Esta página abre el sitio por sí sola.",
    soon: "En breve. Esta página abre el sitio por sí sola en cuanto vuelva.",
    reference: "ID de referencia",
    servedBy: "Servido por Polaris"
};

/** A wrench, as the contents of a stroked 24x24 viewBox. */
const WRENCH =
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>';

/** What the guard's answer header says on this page. */
export const MAINTENANCE_ANSWER = "maintenance";

/** How often the page tries the site again. */
export const MAINTENANCE_REFRESH_SECONDS = 30;

export interface MaintenancePageInput {
    readonly maintenance: GuardMaintenance;
    readonly host?: string;
    readonly acceptLanguage?: string;
    readonly reference: string;
}

/** The page's words, each safe to place in it. */
export function maintenancePage(input: MaintenancePageInput): string {
    const { locale, dir } = wafBlockLocale(input.acceptLanguage);
    const copy = locale === "es-ES" ? ES : EN;
    const { title, message, until } = input.maintenance;
    const at =
        until === undefined
            ? null
            : `${new Date(until * 1000).toISOString().replace("T", " ").slice(0, 16)} UTC`;
    const heading = edgeText(title, copy.heading, PAGE_TITLE_MAX);
    return edgePage({
        lang: locale,
        dir,
        title: heading,
        badge: copy.badge,
        tone: "muted",
        icon: WRENCH,
        heading,
        lead: edgeText(
            message,
            fillBlockCopy(copy.lead, { host: edgeText(input.host, copy.thisSite) }),
            PAGE_MESSAGE_MAX
        ),
        sections: [
            { heading: copy.when, body: at ? fillBlockCopy(copy.at, { at }) : copy.soon }
        ],
        facts: [{ label: copy.reference, value: edgeText(input.reference, "", 64) }],
        note: copy.servedBy,
        refreshSeconds: MAINTENANCE_REFRESH_SECONDS
    });
}

/* -------------------------------------------------------------------------- */
/* The words for a service that fell over                                      */
/* -------------------------------------------------------------------------- */

/** The error page's address for a service with words of its own. */
export function downPagePath(page: ServicePage): string {
    if (!page.title && !page.message) return VACANT_DOWN_PATH;
    const words = new TextEncoder().encode(JSON.stringify([page.title, page.message]));
    const binary = Array.from(words, (byte) => String.fromCharCode(byte)).join("");
    const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `${VACANT_DOWN_PATH}/${encoded}`;
}

/** The words an error page's address carries, or null when it carries none. */
export function downPageWords(path: string): ServicePage | null {
    const bare = path.split("?")[0] ?? "";
    if (!bare.startsWith(`${VACANT_DOWN_PATH}/`)) return null;
    try {
        const encoded = bare.slice(VACANT_DOWN_PATH.length + 1);
        const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
        const words: unknown = JSON.parse(
            new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)))
        );
        if (!Array.isArray(words)) return null;
        const parsed = servicePageSchema.safeParse({ title: words[0], message: words[1] });
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
