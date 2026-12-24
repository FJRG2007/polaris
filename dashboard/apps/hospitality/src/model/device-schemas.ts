/**
 * Inputs of linking and managing devices. Every one is validated before use.
 */

import { z } from "zod";
import { DEFAULT_DEVICE_ROLE, DEVICE_ROLES } from "./device-roles";

const id = z.string().uuid();
const name = z.string().trim().min(1).max(60);

const role = z.enum(DEVICE_ROLES);
export const approveDeviceInput = z.object({
    userCode: z.string().trim().min(1).max(20),
    venueId: id,
    name,
    role: role.default(DEFAULT_DEVICE_ROLE)
});
export const deviceRoleInput = z.object({ id, role });
/** A linked device changing its own role: a manager's PIN says so. */
export const ownDeviceRoleInput = z.object({
    role,
    pin: z
        .string()
        .trim()
        .regex(/^\d{4,8}$/)
        .optional()
});
/** Pins a kitchen screen to one station; null shows every station again. */
export const deviceStationInput = z.object({ id, stationId: id.nullable() });
export const renameDeviceInput = z.object({ id, name });
export const deviceOnly = z.object({ id });
/** An admin's limits on one device: null lifts one. A discount limit is basis points of the order. */
export const deviceLimitsInput = z.object({
    id,
    maxOpenTables: z.number().int().min(1).max(500).nullable(),
    maxDiscountBp: z.number().int().min(0).max(10_000).nullable()
});
const secret = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);
/**
 * What the device itself sends: start a link, poll it with its secret, ask
 * for a carry to another address of this Polaris (with its cookie), or redeem
 * one there.
 */
export const linkRequest = z.discriminatedUnion("step", [
    z.object({ step: z.literal("start") }),
    z.object({ step: z.literal("poll"), deviceCode: z.string().min(20).max(100) }),
    z.object({ step: z.literal("carry") }),
    z.object({ step: z.literal("redeem"), carry: secret })
]);
