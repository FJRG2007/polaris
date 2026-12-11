/**
 * What the time clock's actions accept. A clocking carries the id the device
 * made (so a replay from its offline queue is stored once), the device's own
 * clock, and `offlineAt` when it waited in that queue.
 *
 * Pure.
 */

import { z } from "zod";
import { AMEND_ACTIONS, CLOCK_KINDS, validMonth } from "./clock";

const id = z.string().uuid();
const pin = z.string().trim().regex(/^\d{4,8}$/);
const instant = z.number().int().positive().max(8_640_000_000_000);
/** What Web NFC reads off a tag: its serial number, "04:a2:3b:..." */
const serial = z.string().trim().min(4).max(100).regex(/^[0-9A-Fa-f:\-]+$/);
const month = z.string().refine(validMonth);
const venue = id.nullable().default(null);

export const clockBoardInput = z.object({ venueId: venue });

export const clockInput = z.object({
    id,
    venueId: venue,
    staffId: id,
    kind: z.enum(CLOCK_KINDS),
    pin: pin.optional(),
    deviceAt: instant.optional(),
    offlineAt: instant.optional()
});
export type ClockInput = z.infer<typeof clockInput>;

export const clockTagInput = z.object({
    id,
    venueId: venue,
    serial,
    deviceAt: instant.optional(),
    offlineAt: instant.optional()
});
export type ClockTagInput = z.infer<typeof clockTagInput>;

export const bindTagInput = z.object({ venueId: venue, staffId: id, pin: pin.optional(), serial });
export type BindTagInput = z.infer<typeof bindTagInput>;

export const myClockInput = z.object({ venueId: venue, staffId: id, pin, month });
export type MyClockInput = z.infer<typeof myClockInput>;

export const clockReportInput = z.object({
    venueId: venue,
    month,
    /** The reader's own zone: used only for a venue that has no zone and no country. */
    zone: z.string().trim().max(64).optional()
});
export type ClockReportInput = z.infer<typeof clockReportInput>;

export const amendInput = z
    .object({
        venueId: id,
        staffId: id,
        action: z.enum(AMEND_ACTIONS),
        targetId: id.optional(),
        kind: z.enum(CLOCK_KINDS).optional(),
        at: z.string().datetime({ offset: true }).optional(),
        reason: z.string().trim().min(3).max(200)
    })
    .refine((x) => (x.action === "add" ? x.kind !== undefined && x.at !== undefined : x.targetId !== undefined), { path: ["targetId"] })
    .refine((x) => x.action !== "move" || x.at !== undefined, { path: ["at"] });
export type AmendInput = z.infer<typeof amendInput>;

/** Weekly hours, for the venue (no `staffId`) or one person; null goes back to the default. */
export const clockHoursInput = z.object({
    venueId: id,
    staffId: id.optional(),
    minutes: z.number().int().min(0).max(100 * 60).nullable()
});
export type ClockHoursInput = z.infer<typeof clockHoursInput>;

export const removeTagInput = z.object({ venueId: id, staffId: id });
