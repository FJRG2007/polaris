/**
 * A computer's power link: the cloud instance behind it, started when someone
 * connects and, if asked, stopped once everyone has left. The shapes here are
 * the `cloud-power/1` feed's, checked again on this side because the provider
 * is another app; the timing rules are pure so they can be tested.
 *
 * Client-safe.
 */

import { z } from "zod";

/** An EC2 instance id: `i-` and 8 to 17 lowercase hex digits. Mirrors the feed's own check. */
export const INSTANCE_ID = /^i-[0-9a-f]{8,17}$/;
/** A provider region such as `eu-west-1`. */
export const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

/** How long a connect waits for the computer to start and answer before it gives up. */
export const START_TIMEOUT_MS = 4 * 60_000;
/** How often the screen asks again while the computer starts. */
export const POLL_MS = 5_000;
/** The idle delay a new link starts with. */
export const DEFAULT_IDLE_MINUTES = 15;

export const POWER_STATES = ["creating", "running", "off", "transitioning", "failed", "unknown"] as const;
export type PowerState = (typeof POWER_STATES)[number];

const state = z.enum(POWER_STATES).catch("unknown");

/** What a person saves on a computer. */
export const powerLinkSchema = z.object({
    providerApp: z.string().trim().min(1).max(64),
    accountId: z.string().trim().uuid(),
    region: z.string().trim().toLowerCase().regex(REGION),
    instanceId: z.string().trim().toLowerCase().regex(INSTANCE_ID),
    stopWhenIdle: z.boolean().default(false),
    idleMinutes: z.number().int().min(5).max(1440).default(DEFAULT_IDLE_MINUTES)
});
export type PowerLinkInput = z.input<typeof powerLinkSchema>;
export type PowerLink = z.output<typeof powerLinkSchema>;

/** The feed's answers, one per op. */
export const accountsAnswer = z.object({
    accounts: z
        .array(
            z.object({
                id: z.string(),
                provider: z.string(),
                name: z.string(),
                organization: z.string().nullable()
            })
        )
        .max(500)
});
export const regionsAnswer = z.object({ regions: z.array(z.object({ id: z.string(), label: z.string() })).max(200) });
export const instancesAnswer = z.object({
    instances: z
        .array(z.object({ id: z.string(), name: z.string(), state, address: z.string().nullable() }))
        .max(500)
});
export const powerAnswer = z.object({ state, address: z.string().nullable() });
export type PowerAnswer = z.infer<typeof powerAnswer>;

/**
 * When an idle stop falls due: never while a session is open, and otherwise
 * `idleMinutes` after the last one ended. A computer nobody has used since it
 * was linked is not stopped on the link's account.
 */
export function nextStopDue(openSessions: number, lastEndedAt: Date | null, idleMinutes: number): Date | null {
    if (openSessions > 0 || !lastEndedAt) return null;
    return new Date(lastEndedAt.getTime() + idleMinutes * 60_000);
}

/** Whether the stop that fell due may run now. */
export function stopIsDue(openSessions: number, stopDueAt: Date | null, now: Date): boolean {
    return openSessions === 0 && stopDueAt !== null && stopDueAt.getTime() <= now.getTime();
}

/** What a wake answers the screen: ready to connect, or still starting. */
export type WakeStep = { readonly ready: true } | { readonly ready: false; readonly state: PowerState };
