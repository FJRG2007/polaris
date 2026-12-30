/**
 * Every input the status pages take, normalized and then validated. Shared by
 * the server actions and the forms, so a field is held to the same rule on
 * both sides.
 */

import { z } from "zod";
import { GROUP_COLLAPSE } from "./components";
import { HISTORY_WINDOWS, OVERRIDE_STATES } from "./uptime";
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
    published: z.boolean().default(false),
    subscribersEnabled: z.boolean().default(true),
    historyDays: z
        .number()
        .refine((value) => (HISTORY_WINDOWS as readonly number[]).includes(value))
        .default(90)
});
export type PageInput = z.infer<typeof pageInput>;

/** A link visitors may follow: web addresses only. */
const webLink = trimmed(500).refine(
    (value) => value === "" || /^https?:\/\/[^\s/]+\S*$/i.test(value)
);

/** Tags as typed, separated by commas: trimmed, empties and repeats dropped. */
export function normalizeTags(value: string): string[] {
    return [...new Set(value.split(",").map((tag) => tag.trim()))].filter(Boolean);
}

export const componentInput = z.object({
    pageId: id,
    name: required(80),
    description: trimmed(300).default(""),
    groupId: id.nullable().default(null),
    statusOverride: z.enum(OVERRIDE_STATES).nullable().default(null),
    link: webLink.default(""),
    tags: z.array(required(30)).max(10).default([]),
    hidden: z.boolean().default(false)
});
export type ComponentInput = z.infer<typeof componentInput>;

export const groupInput = z.object({
    pageId: id,
    name: required(80),
    collapse: z.enum(GROUP_COLLAPSE).default("expanded")
});
export type GroupInput = z.infer<typeof groupInput>;

export const moveInput = z.object({ id, direction: z.enum(["up", "down"]) });

export const incidentInput = z.object({
    pageId: id,
    title: required(120),
    impact: z.enum(INCIDENT_IMPACTS),
    state: z.enum(INCIDENT_STATES).default("investigating"),
    body: required(2000),
    componentIds: z.array(id).max(50).default([]),
    notify: z.boolean().default(true)
});

export const incidentUpdateInput = z.object({
    incidentId: id,
    state: z.enum(INCIDENT_STATES),
    body: required(2000),
    notify: z.boolean().default(true)
});

export const maintenanceInput = z
    .object({
        pageId: id,
        title: required(120),
        body: trimmed(2000).default(""),
        componentIds: z.array(id).max(50).default([]),
        startsAt: z.coerce.date(),
        endsAt: z.coerce.date(),
        notify: z.boolean().default(true)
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
