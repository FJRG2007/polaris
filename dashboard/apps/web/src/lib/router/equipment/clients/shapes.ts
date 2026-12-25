/**
 * The shapes of what an operator asks for on one device: a speed cap, and a
 * restriction (internet, destinations, hours). Zod only, nothing server-side, so
 * the Clients screen validates what it sends with the same schema the server
 * checks it against. Pure.
 */

import { z } from "zod";

/** A cap, in megabits a second, either way. */
export const LIMIT_MBPS = { min: 1, max: 10_000 } as const;

export const limitSchema = z.object({
    down: z
        .number()
        .int("badLimit")
        .min(LIMIT_MBPS.min, "badLimit")
        .max(LIMIT_MBPS.max, "badLimit"),
    up: z.number().int("badLimit").min(LIMIT_MBPS.min, "badLimit").max(LIMIT_MBPS.max, "badLimit")
});
export type Limit = z.infer<typeof limitSchema>;

/** How long a device can be sent away for, in minutes: up to a year. */
export const TIMEOUT_MINUTES = { min: 1, max: 525_600 } as const;

export const timeoutSchema = z
    .number()
    .int("badTimeout")
    .min(TIMEOUT_MINUTES.min, "badTimeout")
    .max(TIMEOUT_MINUTES.max, "badTimeout");

/** The most destinations one device can be kept from. */
export const MAX_DESTINATIONS = 8;

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "badTime");

export const scheduleSchema = z
    .object({
        days: z.array(z.enum(DAYS)).min(1, "badDays").max(7),
        from: clock,
        to: clock
    })
    .refine((one) => one.from !== one.to, "badTime");
export type Schedule = z.infer<typeof scheduleSchema>;

/** `203.0.113.7` or `203.0.113.0/24`: an IPv4 address with an optional prefix, in range. */
export function isDestination(value: string): boolean {
    const found = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(value);
    if (!found) return false;
    const octets = found.slice(1, 5).map(Number);
    return (
        octets.every((octet) => octet <= 255) && (found[5] === undefined || Number(found[5]) <= 32)
    );
}

export const restrictionSchema = z
    .object({
        scope: z.enum(["internet", "everything", "destinations"]),
        destinations: z
            .array(z.string().trim().refine(isDestination, "badDestination"))
            .max(MAX_DESTINATIONS, "tooManyDestinations")
            .default([]),
        schedule: scheduleSchema.nullable().default(null)
    })
    .refine(
        (one) => (one.scope === "destinations") === one.destinations.length > 0,
        "badDestination"
    );
export type Restriction = z.infer<typeof restrictionSchema>;

/** Kept here, not with the rules: client components reach it, and the rules reach the server. */
export const PRIVATE_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"] as const; // enigma:allow-private-value - RFC 1918 range
