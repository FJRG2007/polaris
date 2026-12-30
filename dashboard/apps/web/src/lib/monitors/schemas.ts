/**
 * A monitor as typed, normalized and then validated. Shared by the server
 * actions and the dialog, so a field is held to the same rule on both sides.
 */

import { isRemote, LOCAL, MAX_LOCATIONS, REMOTE_KINDS } from "./locations";
import {
    GAME_EDITIONS,
    MAX_GROUP_MEMBERS,
    groupMembers,
    isMetricRule,
    isMetricSelector
} from "./kinds";
import { z } from "zod";
import {
    DEFAULT_CERT_WARN_DAYS,
    DEFAULT_FAIL_AFTER,
    DNS_TYPES,
    HTTP_METHODS,
    MAX_FAIL_AFTER,
    MAX_INTERVAL_SEC,
    MAX_PUSH_INTERVAL_SEC,
    MAX_TIMEOUT_MS,
    MIN_INTERVAL_SEC,
    MIN_TIMEOUT_MS,
    parseHeaders
} from "./checks";

const id = z.string().uuid();
const trimmed = (max: number) => z.string().trim().max(max);

const host = z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(253)
    .regex(/^[a-z0-9.:[\]-]+$/);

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

/** A tag as typed: trimmed, lowercased, inner spaces collapsed. */
export function normalizeTag(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export const MAX_TAGS = 10;

const tags = z
    .array(z.string().transform(normalizeTag).pipe(z.string().min(1).max(24)))
    .max(MAX_TAGS)
    .default([])
    .transform((list) => [...new Set(list)]);

const moment = z.preprocess(
    (value) => (value === "" || value === undefined ? null : value),
    z.coerce.date().nullable()
);

const checkBase = {
    /** A status page service to show a new monitor on. */
    componentId: id.nullable().default(null),
    /** What it is called; empty shows its target. */
    name: z.string().trim().max(80).default(""),
    tags,
    maintenanceStartsAt: moment.default(null),
    maintenanceEndsAt: moment.default(null),
    intervalSec: z.coerce.number().int().min(MIN_INTERVAL_SEC).max(MAX_INTERVAL_SEC).default(60),
    timeoutMs: z.coerce.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS).default(10_000),
    enabled: z.boolean().default(true),
    /** Checked from here and these servers; empty is this Polaris alone. */
    locations: z
        .array(z.union([z.literal(LOCAL), id]))
        .max(MAX_LOCATIONS)
        .default([])
        .transform((list) => [...new Set(list)]),
    /** Failed runs in a row before the down notification. */
    failAfter: z.coerce.number().int().min(1).max(MAX_FAIL_AFTER).default(DEFAULT_FAIL_AFTER)
};

const port = z.coerce.number().int().min(1).max(65_535);

/** A response slower than this counts as down; null accepts any. */
const maxLatencyMs = z.coerce.number().int().min(1).max(MAX_TIMEOUT_MS).nullable().default(null);

/** Days before a certificate expires to be told; null never. */
const certWarnDays = z.coerce
    .number()
    .int()
    .min(1)
    .max(90)
    .nullable()
    .default(DEFAULT_CERT_WARN_DAYS);

/** A pasted address with no scheme reads as https, when it looks like one: a
 *  name with a dot or a port. A single word is left as typed, and refused. */
export function normalizeUrl(value: unknown): unknown {
    if (typeof value !== "string") return value;
    const text = value.trim();
    const bare = /^(\[[0-9a-f:.]+\]|[a-z0-9-]+(\.[a-z0-9-]+)+|[a-z0-9-]+(?=:\d))(:\d+)?([/?#]\S*)?$/i;
    return bare.test(text) ? `https://${text}` : text;
}

const byKind = z.discriminatedUnion("kind", [
    z.object({
        ...checkBase,
        kind: z.literal("http"),
        target: z.preprocess(normalizeUrl, httpUrl),
        expectStatus: z.coerce.number().int().min(100).max(599).nullable().default(null),
        keyword: trimmed(200).default(""),
        keywordAbsent: z.boolean().default(false),
        jsonPath: trimmed(200).default(""),
        jsonExpect: trimmed(200).default(""),
        expectHeader: trimmed(300)
            .default("")
            .refine((value) => value === "" || /^[A-Za-z0-9!#$%&'*+.^_`|~-]+(\s*:.*)?$/.test(value)),
        method: z.enum(HTTP_METHODS).default("GET"),
        headers: trimmed(4000)
            .default("")
            .refine((value) => parseHeaders(value) !== null, { message: "headers" }),
        requestBody: z.string().max(8000).default(""),
        followRedirects: z.boolean().default(true),
        maxLatencyMs,
        certWarnDays
    }),
    z.object({ ...checkBase, kind: z.literal("tcp"), target: host, port, maxLatencyMs }),
    z.object({
        ...checkBase,
        kind: z.literal("grpc"),
        target: host,
        port,
        /** The service asked about; empty is the whole server. */
        keyword: trimmed(120).default(""),
        variant: z.enum(["tls", "plain"]).default("tls"),
        maxLatencyMs
    }),
    z.object({
        ...checkBase,
        kind: z.literal("prometheus"),
        target: z.preprocess(normalizeUrl, httpUrl),
        jsonPath: trimmed(200).refine(isMetricSelector, { message: "metric" }),
        jsonExpect: trimmed(40).refine(isMetricRule, { message: "rule" })
    }),
    z.object({
        ...checkBase,
        kind: z.literal("game"),
        target: host,
        port,
        variant: z.enum(GAME_EDITIONS).default("java"),
        maxLatencyMs
    }),
    z.object({
        ...checkBase,
        kind: z.literal("group"),
        target: z
            .string()
            .transform((value) => groupMembers(value))
            .pipe(z.array(id).min(1).max(MAX_GROUP_MEMBERS))
            .transform((ids) => ids.join(",")),
        variant: z.enum(["all", "any"]).default("all")
    }),
    z.object({ ...checkBase, kind: z.literal("database"), target: id }),
    z.object({ ...checkBase, kind: z.literal("container"), target: id }),
    z.object({
        ...checkBase,
        kind: z.literal("ping"),
        target: host,
        port: port.default(443),
        maxLatencyMs
    }),
    z.object({ ...checkBase, kind: z.literal("icmp"), target: host, maxLatencyMs }),
    z.object({
        ...checkBase,
        kind: z.literal("tls"),
        target: host,
        port: port.default(443),
        certWarnDays
    }),
    z.object({
        ...checkBase,
        kind: z.literal("dns"),
        target: host,
        dnsType: z.enum(DNS_TYPES),
        dnsExpect: trimmed(255).default("")
    }),
    z.object({
        ...checkBase,
        kind: z.literal("push"),
        intervalSec: z.coerce
            .number()
            .int()
            .min(MIN_INTERVAL_SEC)
            .max(MAX_PUSH_INTERVAL_SEC)
            .default(300),
        graceSec: z.coerce.number().int().min(0).max(86_400).default(60)
    })
]);
/** A monitor as saved: a maintenance window has both ends, in order, or none. */
export const checkInput = byKind.superRefine((value, ctx) => {
    // A server runs a plain request or a connection: nothing that reads the answer.
    if (
        isRemote(value.locations) &&
        (!REMOTE_KINDS.includes(value.kind) ||
            (value.kind === "http" &&
                (value.keyword !== "" ||
                    value.jsonPath !== "" ||
                    value.expectHeader !== "" ||
                    value.headers !== "" ||
                    !["GET", "HEAD"].includes(value.method))))
    ) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["locations"],
            message: "locations"
        });
    }
    const { maintenanceStartsAt: from, maintenanceEndsAt: to } = value;
    if (!from && !to) return;
    if (!from || !to || to.getTime() <= from.getTime()) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["maintenanceEndsAt"],
            message: "endsBeforeStart"
        });
    }
});
export type CheckInput = z.infer<typeof checkInput>;

export const idInput = z.object({ id });
