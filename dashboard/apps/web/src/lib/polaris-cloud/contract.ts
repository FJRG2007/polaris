/**
 * The Polaris Cloud contract, as this version of Polaris speaks it.
 *
 * Polaris Cloud gives an instance a free name, `<name>.onpolaris.app`, that follows
 * the home's public address and carries a wildcard certificate for everything under
 * it. The service is reached at a fixed address baked into each release - never a
 * setting - so an install that is only ever updated from the Update button still
 * knows where to go, and nothing about it is read from the environment.
 *
 * Everything the service answers is checked here before it is used: a response is
 * external input like any other, and a shape this version does not expect is a
 * failure with a sentence, never a value carried into DNS or onto the edge.
 */

import { z } from "zod";

/** The zone every instance name lives under. */
export const CLOUD_ZONE = "onpolaris.app";

/** The API every call goes to. Fixed in code on purpose (see above). */
export const CLOUD_API_BASE = `https://api.${CLOUD_ZONE}/v1`;

/** The audience every instance token names. */
export const CLOUD_TOKEN_AUDIENCE = `https://api.${CLOUD_ZONE}`;

/** What the instance tells the service it is, on every link and heartbeat. */
export const CLOUD_EDITIONS = ["full", "limited"] as const;
export type CloudEdition = (typeof CLOUD_EDITIONS)[number];

/** The error codes the service answers with. Branch on these; show `message`. */
export const CLOUD_ERROR_CODES = [
    "invalidRequest",
    "rateLimited",
    "unauthorized",
    "revoked",
    "suspended",
    "notFound",
    "betaRequired",
    "nameUnavailable",
    "noAssignedName",
    "planLimit",
    "noActiveName",
    "tooManyChallenges",
    "keyAlreadyLinked",
    "invalidGrant",
    "expired",
    "denied",
    "alreadyUsed",
    "conflict",
    "unavailable",
    // The device-flow answers to polling `/link/token` without a code (RFC 8628 3.5).
    "authorization_pending",
    "slow_down",
    "access_denied",
    "expired_token"
] as const;
export type CloudErrorCode = (typeof CLOUD_ERROR_CODES)[number];

/** A name label the service hands out: what `<name>.onpolaris.app` is built from. */
const nameLabel = z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);

/** A hostname inside the zone, checked to really be inside it. */
const cloudHostname = z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .refine((value) => value.endsWith(`.${CLOUD_ZONE}`), "not a Polaris Cloud hostname");

const isoDate = z.string().datetime({ offset: true });

const addressesSchema = z.object({
    ipv4: z.string().ip({ version: "v4" }).nullable(),
    ipv6: z.string().ip({ version: "v6" }).nullable()
});

/** How often the service wants a heartbeat. Clamped where it is used. */
const intervalSchema = z.number().int().positive().max(7 * 24 * 60 * 60);

export const cloudErrorSchema = z.object({
    error: z.string().max(64),
    message: z.string().max(500).optional(),
    /** Seconds to wait before polling again, on the device-flow answers. */
    interval: z.number().int().positive().max(60).optional()
});

export const linkRequestResponseSchema = z.object({
    requestId: z.string().uuid(),
    authorizeUrl: z
        .string()
        .url()
        .max(2048)
        .refine((value) => value.startsWith("https://"), "the approval page must be https"),
    expiresAt: isoDate,
    expiresIn: z.number().int().positive().max(3600)
});
export type LinkRequestResponse = z.infer<typeof linkRequestResponseSchema>;

export const linkTokenResponseSchema = z.object({
    instanceId: z.string().uuid(),
    name: nameLabel,
    hostname: cloudHostname,
    heartbeatIntervalSeconds: intervalSchema
});
export type LinkTokenResponse = z.infer<typeof linkTokenResponseSchema>;

export const instanceViewSchema = z.object({
    instanceId: z.string().uuid(),
    status: z.enum(["active", "suspended"]).catch("active"),
    suspendedReason: z.string().max(500).nullable().optional(),
    plan: z.string().max(40),
    name: nameLabel.nullable(),
    nameStatus: z.string().max(20).nullable(),
    hostname: cloudHostname.nullable(),
    addresses: addressesSchema,
    lastSeenAt: isoDate.nullable(),
    minecraft: z
        .array(z.object({ label: z.string().max(63), port: z.number().int(), hostname: cloudHostname.nullable() }))
        .max(200)
        .catch([]),
    warnings: z
        .array(
            z.object({
                code: z.string().max(64),
                message: z.string().max(500),
                until: isoDate.optional()
            })
        )
        .max(20)
        .catch([]),
    heartbeatIntervalSeconds: intervalSchema,
    dashboardUrl: z
        .string()
        .url()
        .max(2048)
        .refine((value) => value.startsWith("https://"), "must be https")
        .optional()
});
export type CloudInstanceView = z.infer<typeof instanceViewSchema>;

export const heartbeatResponseSchema = z.object({
    addresses: addressesSchema,
    published: z.boolean(),
    heartbeatIntervalSeconds: intervalSchema
});
export type HeartbeatResponse = z.infer<typeof heartbeatResponseSchema>;

export const acmeChallengeResponseSchema = z.object({
    id: z.string().uuid(),
    fqdn: cloudHostname,
    expiresAt: isoDate
});

export const gamesResponseSchema = z.object({
    minecraft: z
        .array(z.object({ label: z.string().max(63), port: z.number().int(), hostname: cloudHostname.nullable() }))
        .max(200)
});

/** A Minecraft: Java server as the service publishes it: `<label>.mc.<name>`. */
export const cloudGameSchema = z.object({
    label: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
    port: z.number().int().min(1).max(65535)
});
export type CloudGame = z.infer<typeof cloudGameSchema>;

/** The most game servers sent at once: the Free plan's allowance. */
export const CLOUD_MAX_GAMES = 20;

/** A one-time code as the approval page shows it (`XXXX-XXXX-XXXX`) or as typed. */
export const linkCodeSchema = z
    .string()
    .max(40)
    .transform((value) => value.toUpperCase().replace(/[^A-Z0-9]/g, ""))
    .pipe(z.string().length(12, "The code has 12 letters and digits."));

/** The address `<label>.mc.<name>.onpolaris.app` a player types. */
export function cloudGameHostname(label: string, hostname: string): string {
    return `${label}.mc.${hostname}`;
}
