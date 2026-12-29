/**
 * Unattended access's inputs, limits and shapes (docs/remote-support-plan.md,
 * phase 8). Client-safe.
 */

import { z } from "zod";
import { SUPPORT_ACCESS_KEY_ALPHABET, isTimeZone } from "@polaris/core/support-protocol";

export const UNATTENDED_LIMITS = Object.freeze({
    /** How long a computer's pairing code can be approved. */
    pairingTtlMs: 10 * 60_000,
    pairingsPerAddress: 5,
    pairingsPerInstance: 60,
    /** Pairing codes one account may look up or approve per window. */
    approvalsPerAccount: 20,
    /** Calls with a token nothing knows, per address. */
    unknownTokensPerAddress: 30,
    windowMs: 10 * 60_000,
    devicesPerAccount: 50,
    allowedPeople: 20,
    /** A computer that has not called for this long is offline. */
    onlineMs: 30_000,
    /** A session nobody picked up in this long is over. */
    offerMs: 60_000,
    /** A joined session the relay has said nothing about for this long is over. */
    silentMs: 150_000,
    recentSessions: 5
});

export const PAIRING_CODE_LENGTH = 8;

const PAIRING_CODE = new RegExp(`^[${SUPPORT_ACCESS_KEY_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);

/** As typed, without case, spaces or dashes. */
export const pairingCodeSchema = z
    .string()
    .max(20)
    .transform((typed) => typed.replace(/[\s-]/g, "").toUpperCase())
    .pipe(z.string().regex(PAIRING_CODE));

export const deviceTokenSchema = z.string().regex(/^[A-Z0-9]{40}$/);

/** A computer's own words about itself, shown to the person approving it. */
const label = (max: number) =>
    z
        .string()
        .transform((value) => value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max));

export const unattendedPolicySchema = z
    .object({
        /** Email addresses or usernames of who else may connect. */
        people: z
            .array(z.string().trim().toLowerCase().min(1).max(254))
            .max(UNATTENDED_LIMITS.allowedPeople),
        days: z.number().int().min(1).max(127),
        fromMinute: z.number().int().min(0).max(1439),
        toMinute: z.number().int().min(0).max(1440),
        timeZone: z.string().max(64).refine(isTimeZone),
        maxSessionMinutes: z.number().int().min(5).max(720)
    })
    .strict();

export type UnattendedPolicy = z.infer<typeof unattendedPolicySchema>;

export const pairingLookupSchema = z.object({ code: pairingCodeSchema }).strict();
export const approvePairingSchema = z
    .object({ code: pairingCodeSchema, policy: unattendedPolicySchema })
    .strict();
export const updateDeviceSchema = z
    .object({ id: z.string().uuid(), policy: unattendedPolicySchema })
    .strict();
export const deviceIdSchema = z.object({ id: z.string().uuid() }).strict();

export const agentRequestSchema = z.discriminatedUnion("op", [
    z
        .object({
            op: z.literal("pair"),
            name: label(120).pipe(z.string().min(1)),
            platform: label(60)
        })
        .strict(),
    z.object({ op: z.literal("poll"), token: deviceTokenSchema, locked: z.boolean() }).strict(),
    z.object({ op: z.literal("end"), token: deviceTokenSchema, id: z.string().uuid() }).strict(),
    z.object({ op: z.literal("revoke"), token: deviceTokenSchema }).strict()
]);

export interface PairingStarted {
    readonly code: string;
    readonly token: string;
    readonly expiresAt: number;
}

export interface UnattendedOffer {
    readonly sessionId: string;
    readonly viewerName: string;
    readonly ticket: { readonly token: string; readonly path: string };
    readonly binding: string;
    readonly endsAt: number;
}

export type AgentState =
    | { readonly state: "pending" }
    | { readonly state: "revoked" }
    | {
          readonly state: "approved";
          readonly ownerName: string;
          readonly offer: UnattendedOffer | null;
      };

export interface UnattendedSessionLog {
    readonly id: string;
    readonly person: string;
    readonly outcome: string;
    readonly createdAt: number;
    readonly endedAt: number | null;
}

export interface UnattendedDevice {
    readonly id: string;
    readonly name: string;
    readonly platform: string;
    /** Whether the reader approved it, and so may change it. */
    readonly mine: boolean;
    readonly ownerName: string;
    readonly online: boolean;
    readonly locked: boolean;
    readonly lastSeenAt: number | null;
    /** The policy and the connections, for the owner only. */
    readonly policy: UnattendedPolicy | null;
    readonly sessions: readonly UnattendedSessionLog[];
}

export interface UnattendedConnection {
    readonly sessionId: string;
    readonly ticket: { readonly token: string; readonly path: string };
    readonly binding: string;
}
