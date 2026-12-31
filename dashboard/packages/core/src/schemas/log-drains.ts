/**
 * Where a project's logs are also sent, as its form fills it and its action
 * checks it. Each kind asks for its own fields; an issue's message is a code the
 * screen puts into words.
 */

import { z } from "zod";

/** The most places one project sends its logs to. */
export const MAX_LOG_DRAINS = 10;

export const LOG_DRAIN_KINDS = ["loki", "datadog", "axiom", "betterstack", "otlp", "json"] as const;
export type LogDrainKind = (typeof LOG_DRAIN_KINDS)[number];

/** Datadog's sites, as its site list names them. */
export const DATADOG_SITES = [
    "datadoghq.com",
    "us3.datadoghq.com",
    "us5.datadoghq.com",
    "datadoghq.eu",
    "uk1.datadoghq.com",
    "ap1.datadoghq.com",
    "ap2.datadoghq.com",
    "ddog-gov.com",
    "us2.ddog-gov.com"
] as const;

export const AXIOM_REGIONS = ["us-east-1", "eu-central-1"] as const;

const address = z
    .string()
    .trim()
    .min(1, "url")
    .max(2000, "url")
    .refine((value) => {
        try {
            const url = new URL(value);
            return (
                (url.protocol === "https:" || url.protocol === "http:") &&
                !url.username &&
                !url.password
            );
        } catch {
            return false;
        }
    }, "url");

const username = z.string().trim().max(200, "username").regex(/^[^:\p{Cc}]*$/u, "username").default("");
/** The header a key goes in, for a receiver that has its own. */
const header = z
    .string()
    .trim()
    .max(100, "header")
    .regex(/^[A-Za-z0-9-]*$/, "header")
    .refine(
        (value) => !/^(host|content-length|content-type|transfer-encoding|connection)$/i.test(value),
        "header"
    )
    .default("");

/** Where the lines go, per kind. Nothing in it is secret. */
export const logDrainConfigSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("loki"), url: address, username }),
    z.object({ kind: z.literal("datadog"), site: z.enum(DATADOG_SITES) }),
    z.object({
        kind: z.literal("axiom"),
        region: z.enum(AXIOM_REGIONS),
        dataset: z.string().trim().min(1, "dataset").max(128, "dataset").regex(/^[A-Za-z0-9._-]+$/, "dataset")
    }),
    z.object({ kind: z.literal("betterstack"), url: address }),
    z.object({ kind: z.literal("otlp"), url: address, username, header }),
    z.object({ kind: z.literal("json"), url: address, username, header })
]);
export type LogDrainConfig = z.infer<typeof logDrainConfigSchema>;

/** The kinds that take nothing without a key. */
export function logDrainNeedsToken(kind: LogDrainKind): boolean {
    return kind === "datadog" || kind === "axiom" || kind === "betterstack";
}

/** The parts of a destination that decide who is handed the key. A key already
 *  stored is only used again while these stay the same. */
export function logDrainDestination(config: LogDrainConfig): string {
    if (config.kind === "datadog") return `datadog ${config.site}`;
    if (config.kind === "axiom") return `axiom ${config.region}`;
    return `${config.kind} ${new URL(config.url).origin}`;
}

export const logDrainInputSchema = z.object({
    projectId: z.string().uuid(),
    /** Set when changing one that exists. */
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1, "name").max(80, "name"),
    environmentIds: z.array(z.string().uuid()).max(200).default([]),
    /** Left out keeps the stored one. */
    token: z.string().trim().max(4000, "token").regex(/^[\x21-\x7e]*$/, "token").optional(),
    config: logDrainConfigSchema
});
export type LogDrainInput = z.infer<typeof logDrainInputSchema>;
