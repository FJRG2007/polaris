/**
 * Remote support's inputs and limits (docs/remote-support-plan.md, phase 1).
 * Every limit has its value here, in code: an install that only ever gets the
 * Update button has nothing else to read them from. Client-safe.
 */

import { z } from "zod";
import {
    SUPPORT_CODE_LIMITS,
    SUPPORT_MODES,
    SUPPORT_ROLES,
    supportRendezvousSchema
} from "@polaris/core/support-protocol";

/** The instance switch, in the dashboard's settings table. Missing is on. */
export const SUPPORT_SWITCH_KEY = "remote-desktops.support";
export const SUPPORT_SWITCH_OFF = "off";

export const SUPPORT_LIMITS = Object.freeze({
    /** Codes one account may issue per hour. */
    codesPerHour: 10,
    /** Redemptions one account, and one address, may try per window. */
    redeemsPerAccount: 20,
    redeemsPerAddress: 30,
    redeemWindowMs: 10 * 60_000,
    /** Sessions one account may have open at once, on either end. */
    liveSessionsPerAccount: 3,
    /** A session left open longer than this (a relay that restarted mid-session) no longer counts as open. */
    liveSessionMs: 12 * 60 * 60_000,
    /** Rendezvous digits drawn before giving up because too many codes are live. */
    rendezvousTries: 20,
    codeTtlMs: SUPPORT_CODE_LIMITS.ttlMs,
    attemptsPerCode: SUPPORT_CODE_LIMITS.attempts
});

export const createSupportCodeSchema = z
    .object({
        /** Who shows the code: the helped computer (`host`) or the person helping (`viewer`). */
        role: z.enum(SUPPORT_ROLES),
        mode: z.enum(SUPPORT_MODES).default("view"),
        /** Where it was asked from: a code read out, or a chat call whose sharer allowed control. Audited. */
        origin: z.enum(["code", "call"]).default("code")
    })
    .strict();

export const redeemSupportCodeSchema = z.object({ rendezvous: supportRendezvousSchema }).strict();

export const supportSessionIdSchema = z.object({ id: z.string().uuid() }).strict();

export const supportSwitchSchema = z.object({ on: z.boolean() }).strict();

export interface SupportTicket {
    readonly token: string;
    readonly path: string;
    readonly expiresAt: number;
}

export interface IssuedSupportCode {
    readonly sessionId: string;
    /** The first four digits; the device showing the code adds its own five. */
    readonly rendezvous: string;
    readonly expiresAt: number;
    readonly ticket: SupportTicket;
}

export interface RedeemedSupportCode {
    readonly sessionId: string;
    readonly role: (typeof SUPPORT_ROLES)[number];
    /** Who showed the code, for the person deciding whether to let them in. */
    readonly issuerName: string;
    readonly ticket: SupportTicket;
}
