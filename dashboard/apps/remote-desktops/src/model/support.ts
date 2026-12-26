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
    /**
     * What somebody with no account may try per window, per address and across the
     * instance. A helper's invite is exempt from the second, so tries at codes
     * cannot keep out the people who were sent a link.
     */
    guestRedeemsPerAddress: 8,
    guestRedeemsPerInstance: 60,
    /** Invite pages one address may open per window. */
    invitesPerAddress: 60,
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

/** A session's invite: its id and a keyed tag, carried by the link the helper sends. */
export const supportInviteSchema = z
    .string()
    .max(128)
    .regex(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);

/** A guest's redemption; `invite` is there when they came by the helper's link. */
export const redeemSupportCodeAsGuestSchema = redeemSupportCodeSchema.extend({
    invite: supportInviteSchema.optional()
});

/** The key a guest holds for the one session they redeemed. */
export const supportGuestKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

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
    /** What both ends bind the handshake to: the same on every address of this Polaris. */
    readonly binding: string;
    /** For the invite link, when the helper shows the code; null when the helped computer does. */
    readonly invite: string | null;
}

/** What an invite link says before anything is taken. */
export interface SupportInviteInfo {
    readonly helperName: string;
    readonly expiresAt: number;
}

export interface GuestSupportSession {
    readonly sessionId: string;
    readonly issuerName: string;
    readonly ticket: SupportTicket;
    readonly binding: string;
    readonly guestKey: string;
}

export interface RedeemedSupportCode {
    readonly sessionId: string;
    readonly role: (typeof SUPPORT_ROLES)[number];
    /** Who showed the code, for the person deciding whether to let them in. */
    readonly issuerName: string;
    readonly ticket: SupportTicket;
    readonly binding: string;
}
