/**
 * Every input the status pages take, normalized and then validated. Shared by
 * the server actions and the forms, so a field is held to the same rule on
 * both sides.
 */

import { z } from "zod";
import { INCIDENT_IMPACTS, INCIDENT_STATES } from "./incidents";

const trimmed = (max: number) => z.string().trim().max(max);
const required = (max: number) => trimmed(max).min(1);
const id = z.string().uuid();

/** A slug as typed: lowercased, spaces to dashes, then held to the shape. */
export function normalizeSlug(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .replace(/[\s_]+/g, "-")
        .replace(/-+/g, "-");
}

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;

const slug = z.preprocess(
    (value) => (typeof value === "string" ? normalizeSlug(value) : value),
    z.string().regex(SLUG_PATTERN)
);

export const pageInput = z.object({
    title: required(80),
    slug,
    description: trimmed(500).default(""),
    published: z.boolean().default(false)
});
export type PageInput = z.infer<typeof pageInput>;

export const componentInput = z.object({
    pageId: id,
    name: required(80),
    description: trimmed(300).default("")
});

const httpUrl = z
    .string()
    .trim()
    .max(2048)
    .url()
    // Zod runs this even when .url() has already failed, so a half-typed or
    // empty address reaches it: it must answer false, never throw. A throw here
    // took down the whole "Add check" dialog the moment it opened.
    .refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return (
            (url.protocol === "http:" || url.protocol === "https:") &&
            !url.username &&
            !url.password
        );
    });

/** A pasted address with no scheme reads as https, when it looks like one: a
 *  name with a dot or a port. A single word is left as typed, and refused. */
export function normalizeUrl(value: unknown): unknown {
    if (typeof value !== "string") return value;
    const text = value.trim();
    const bare = /^(\[[0-9a-f:.]+\]|[a-z0-9-]+(\.[a-z0-9-]+)+|[a-z0-9-]+(?=:\d))(:\d+)?([/?#]\S*)?$/i;
    return bare.test(text) ? `https://${text}` : text;
}

export const incidentInput = z.object({
    pageId: id,
    title: required(120),
    impact: z.enum(INCIDENT_IMPACTS),
    state: z.enum(INCIDENT_STATES).default("investigating"),
    body: required(2000),
    componentIds: z.array(id).max(50).default([])
});

export const incidentUpdateInput = z.object({
    incidentId: id,
    state: z.enum(INCIDENT_STATES),
    body: required(2000)
});

export const maintenanceInput = z
    .object({
        pageId: id,
        title: required(120),
        body: trimmed(2000).default(""),
        componentIds: z.array(id).max(50).default([]),
        startsAt: z.coerce.date(),
        endsAt: z.coerce.date()
    })
    .refine((value) => value.endsAt.getTime() > value.startsAt.getTime(), {
        path: ["endsAt"],
        message: "endsBeforeStart"
    });

export const idInput = z.object({ id });

/** Names that never get a public certificate, so they cannot serve a page. */
const PRIVATE_SUFFIXES = [".local", ".internal", ".localhost", ".lan", ".home.arpa"];

/** A typed domain as a bare hostname: no scheme, path, port or trailing dot. */
export function normalizeHostname(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
        .replace(/[/?#].*$/, "")
        .replace(/:\d+$/, "")
        .replace(/\.$/, "");
}

/** Whether a hostname can be a page's public address: a full public name, no
 *  wildcard, no IP, no private suffix. */
export function isCustomHostname(value: string): boolean {
    if (value.length > 253) return false;
    if (
        !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)
    ) {
        return false;
    }
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return false;
    if (!/[a-z]/.test(value.slice(value.lastIndexOf(".") + 1))) return false;
    return !PRIVATE_SUFFIXES.some((suffix) => value.endsWith(suffix));
}

export const customDomainInput = z.object({
    id,
    domain: z
        .preprocess(
            (value) => (typeof value === "string" ? normalizeHostname(value) : value),
            z.string().refine(isCustomHostname, { message: "hostname" })
        )
        .nullable()
});

/** An address as it is kept: trimmed, lowercased, then held to the shape. */
export const subscriberEmail = z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
    z.string().max(254).email()
);

export const MIN_PAGE_PASSWORD = 6;

export const pagePasswordInput = z.object({
    id,
    /** Null removes it. */
    password: z.string().min(MIN_PAGE_PASSWORD).max(200).nullable()
});

export const pageHookInput = z.object({
    pageId: id,
    name: required(60),
    url: z.preprocess(normalizeUrl, httpUrl)
});

export const pageHookTarget = z.object({ pageId: id, hookId: id });

export const subscribersInput = z.object({
    pageId: id,
    query: trimmed(254).toLowerCase().default(""),
    cursor: id.nullable().default(null)
});

export const subscriberTarget = z.object({ pageId: id, subscriberId: id });

export const exportInput = z.object({
    id,
    format: z.enum(["json", "incidents", "uptime"])
});
