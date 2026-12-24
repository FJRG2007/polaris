/**
 * What an operator asks for when deciding who may use a network: which kinds of
 * device, whether new ones wait to be approved, and timed access for a person or a
 * device. Zod only and pure, so the screen validates what it sends with the schema
 * the server checks it against.
 *
 * Times are the router's own clock, written `YYYY-MM-DDTHH:mm`: the router is what
 * ends the access, so the router's idea of "now" is the one that counts.
 */

import { z } from "zod";
import { normalizeMac } from "../networks";
import type { DeviceKind } from "../clients/device-kind";
import { DAYS } from "../clients/shapes";

/** Every kind the guess can name, in the order a screen lists them. */
export const DEVICE_KINDS = [
    "computer",
    "phone",
    "tablet",
    "tv",
    "console",
    "printer",
    "camera",
    "speaker",
    "server",
    "iot",
    "network",
    "unknown"
] as const satisfies readonly DeviceKind[];

/** Devices decided on, per network and all together: far past a building, below what stalls a router. */
export const MAX_DECIDED = 50_000;
/** Timed accesses on one router. */
export const MAX_GRANTS = 2_000;
/** Devices one request approves or refuses at once. */
export const MAX_BULK = 500;

const id = z.string().uuid();
const networkId = z.string().regex(/^[a-z0-9]{1,12}$/, "badNetwork");
const mac = z
    .string()
    .transform(normalizeMac)
    .refine((value) => /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(value), "badMac");
const noControl = /^[^\p{Cc}]*$/u;

/** The router's clock to the minute. */
export const STAMP = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;
const stamp = z.string().regex(STAMP, "badTime");

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "badTime");

/** Weekly hours inside the dates: the same days and times every week, never past midnight. */
export const hoursSchema = z
    .object({
        days: z.array(z.enum(DAYS)).min(1, "badDays").max(7),
        from: clock,
        to: clock
    })
    .refine((one) => one.from < one.to, "badTime");
export type Hours = z.infer<typeof hoursSchema>;

export const ruleInputSchema = z.object({
    routerId: id,
    networkId,
    /** Null: any kind. A list: only these kinds are let in. */
    kinds: z.array(z.enum(DEVICE_KINDS)).max(DEVICE_KINDS.length).nullable(),
    /** New devices wait until someone approves them. */
    strict: z.boolean(),
    /** Turning strict on: everything connected now is approved, so nobody is cut off. */
    approveCurrent: z.boolean().default(true),
    confirmSelf: z.boolean().default(false)
});

export const decideInputSchema = z.object({
    routerId: id,
    networkId,
    macs: z.array(mac).min(1, "required").max(MAX_BULK),
    decision: z.enum(["approve", "deny", "forget"])
});

export const grantInputSchema = z
    .object({
        routerId: id,
        // Absent: a new one.
        id: id.optional(),
        mac,
        label: z.string().trim().max(64, "tooLong").regex(noControl, "badText").default(""),
        start: stamp,
        end: stamp,
        hours: hoursSchema.nullable().default(null),
        confirmSelf: z.boolean().default(false)
    })
    .refine((one) => one.start < one.end, { message: "badRange", path: ["end"] });
export type GrantInput = z.infer<typeof grantInputSchema>;

export const grantRemoveSchema = z.object({ routerId: id, id });
