/**
 * Devices linked to a venue: starting a link, approving it, collecting the
 * token, and the admin's list (rename, revoke, last seen).
 *
 * Only hashes are stored - of the device's secret while the link is being
 * made, and of its token after - so a copy of the database links nothing. The
 * token is made once, handed over once (on the poll that collects it) and
 * compared by hash. A device is scoped to one venue; what it may do there is
 * decided by `outcome()`, never by the device.
 *
 * Server-only.
 */

import { worksAt } from "../model/staff-venues";
import { asksWho, readStaffMode } from "../model/staff-mode";
import { prisma } from "@polaris/db";
import { HospitalityRefusal } from "./outcome";
import { publishHospitalityChange } from "./live";
import { CARRY_TTL_MS } from "../model/device-carry";
import { readCustomerScreen } from "../model/customer-screen";
import { deviceRole, type DeviceRole } from "../model/device-roles";
import { createHash, randomBytes } from "node:crypto";
import {
    LINK_TTL_MS,
    SEEN_EVERY_MS,
    normalizeUserCode,
    pollAnswer,
    userCodeFrom,
    type PollAnswer
} from "../model/device-link";

export function hashSecret(secret: string): string {
    return createHash("sha256").update(secret).digest("hex");
}

function newSecret(): string {
    return randomBytes(32).toString("base64url");
}

function newUserCode(): string {
    for (;;) {
        const code = userCodeFrom(randomBytes(32));
        if (code) return code;
    }
}

/** A device asks to be linked: it keeps `deviceCode` and shows `userCode`. */
export async function startLink(): Promise<{
    deviceCode: string;
    userCode: string;
    expiresAt: string;
}> {
    // Codes nobody approved in time are of no use to anyone.
    await prisma.hospitalityDeviceLink.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    const deviceCode = newSecret();
    const expiresAt = new Date(Date.now() + LINK_TTL_MS);
    for (let attempt = 0; ; attempt++) {
        const userCode = newUserCode();
        try {
            await prisma.hospitalityDeviceLink.create({
                data: { userCode, deviceCodeHash: hashSecret(deviceCode), expiresAt }
            });
            return { deviceCode, userCode, expiresAt: expiresAt.toISOString() };
        } catch (error) {
            // A clash on the unique code is retried; anything else is not ours to hide.
            if (attempt >= 3 || (error as { code?: string }).code !== "P2002") throw error;
        }
    }
}

/** The venue's admin approves a code they read off the device or scanned. */
export async function approveLink(
    input: { userCode: string; venueId: string; name: string; role: DeviceRole },
    actorId: string
): Promise<void> {
    const userCode = normalizeUserCode(input.userCode);
    if (!userCode) throw new HospitalityRefusal("devices.badCode");
    const venue = await prisma.hospitalityVenue.findUnique({
        where: { id: input.venueId },
        select: { id: true, archivedAt: true, customerScreen: true }
    });
    if (!venue) throw new HospitalityRefusal("devices.badCode");
    if (venue.archivedAt) throw new HospitalityRefusal("venues.archived");
    refuseOffCustomer(input.role, venue.customerScreen);
    const approved = await prisma.hospitalityDeviceLink.updateMany({
        where: { userCode, approvedAt: null, deviceId: null, expiresAt: { gt: new Date() } },
        data: {
            approvedAt: new Date(),
            approvedById: actorId,
            venueId: venue.id,
            name: input.name,
            role: input.role
        }
    });
    if (approved.count === 0) throw new HospitalityRefusal("devices.badCode");
}

/**
 * The device asks whether it was approved. The first poll after approval
 * makes the device and its token, inside one transaction that also marks the
 * link used, so two racing polls cannot both collect one.
 */
export async function pollLink(
    deviceCode: string
): Promise<{ answer: PollAnswer; token?: string; deviceId?: string; venueId?: string }> {
    const link = await prisma.hospitalityDeviceLink.findUnique({
        where: { deviceCodeHash: hashSecret(deviceCode) }
    });
    if (!link) return { answer: "expired" };
    const now = new Date();
    const answer = pollAnswer(link, now);
    if (answer !== "approved" || !link.venueId) {
        if (answer === "pending")
            await prisma.hospitalityDeviceLink.update({
                where: { id: link.id },
                data: { lastPolledAt: now }
            });
        return { answer };
    }
    const venueId = link.venueId;
    const token = newSecret();
    const device = await prisma.$transaction(async (tx) => {
        const made = await tx.hospitalityDevice.create({
            data: {
                venueId,
                name: link.name,
                role: deviceRole(link.role),
                tokenHash: hashSecret(token),
                createdById: link.approvedById,
                lastSeenAt: now
            },
            select: { id: true }
        });
        const claimed = await tx.hospitalityDeviceLink.updateMany({
            where: { id: link.id, deviceId: null },
            data: { deviceId: made.id }
        });
        if (claimed.count === 0) throw new HospitalityRefusal("devices.badCode");
        return made;
    });
    // The Devices tab that approved it shows it the moment it collected its token.
    publishHospitalityChange({ venueId, actorId: device.id, topic: "devices" });
    return { answer: "approved", token, deviceId: device.id, venueId };
}

/** The device a token belongs to, if it is still linked. Marks it seen, at most once a minute. */
export async function deviceFromToken(token: string): Promise<{
    id: string;
    name: string;
    venueId: string;
    role: DeviceRole;
    staff: { id: string; name: string } | null;
} | null> {
    if (!token || token.length > 200) return null;
    const device = await prisma.hospitalityDevice.findUnique({
        where: { tokenHash: hashSecret(token) },
        select: {
            id: true,
            name: true,
            venueId: true,
            role: true,
            revokedAt: true,
            lastSeenAt: true,
            staffId: true
        }
    });
    if (!device || device.revokedAt) return null;
    if (!device.lastSeenAt || Date.now() - device.lastSeenAt.getTime() > SEEN_EVERY_MS) {
        await prisma.hospitalityDevice
            .update({ where: { id: device.id }, data: { lastSeenAt: new Date() } })
            .catch(() => undefined);
    }
    return {
        id: device.id,
        name: device.name,
        venueId: device.venueId,
        role: deviceRole(device.role),
        staff: await onDuty(device.venueId, device.staffId)
    };
}

/**
 * The person serving on a device, when the venue asks who is serving and that
 * person is still on its staff. Anything else serves under the device's name.
 */
async function onDuty(
    venueId: string,
    staffId: string | null
): Promise<{ id: string; name: string } | null> {
    if (!staffId) return null;
    const [venue, person] = await Promise.all([
        prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { staffMode: true } }),
        prisma.hospitalityStaff.findFirst({
            where: { id: staffId, ...worksAt(venueId), active: true },
            select: { id: true, name: true }
        })
    ]);
    return venue && asksWho(readStaffMode(venue.staffMode)) ? person : null;
}

export interface DeviceView {
    readonly id: string;
    readonly name: string;
    readonly role: DeviceRole;
    readonly lastSeenAt: string | null;
    readonly createdAt: string;
    /** Open checks it may hold at once; null: no limit. */
    readonly maxOpenTables: number | null;
    /** Largest discount it may give, in basis points of the order; null: no limit. */
    readonly maxDiscountBp: number | null;
    /** The station a kitchen screen is pinned to (a station row's id); null: it shows every station. */
    readonly stationId: string | null;
}

/** An admin's limits on one device; null lifts a limit. */
export interface DeviceLimits {
    readonly maxOpenTables: number | null;
    readonly maxDiscountBp: number | null;
}

export async function listDevices(venueId: string): Promise<DeviceView[]> {
    const rows = await prisma.hospitalityDevice.findMany({
        where: { venueId, revokedAt: null },
        orderBy: { createdAt: "asc" },
        select: {
            id: true,
            name: true,
            role: true,
            lastSeenAt: true,
            createdAt: true,
            maxOpenTables: true,
            maxDiscountBp: true,
            stationId: true
        },
        take: 500
    });
    return rows.map((d) => ({
        id: d.id,
        name: d.name,
        role: deviceRole(d.role),
        lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
        createdAt: d.createdAt.toISOString(),
        maxOpenTables: d.maxOpenTables ?? null,
        maxDiscountBp: d.maxDiscountBp ?? null,
        stationId: d.stationId ?? null
    }));
}

/** Tells the Devices tab of the device's venue to read its list again. */
async function changed(id: string, actorId: string): Promise<void> {
    const device = await prisma.hospitalityDevice.findUnique({
        where: { id },
        select: { venueId: true }
    });
    if (device) publishHospitalityChange({ venueId: device.venueId, actorId, topic: "devices" });
}

export async function renameDevice(id: string, name: string, actorId: string): Promise<void> {
    await prisma.hospitalityDevice.updateMany({ where: { id, revokedAt: null }, data: { name } });
    await changed(id, actorId);
}

/** A venue with the customer screen switched off has no device in that role. */
function refuseOffCustomer(role: DeviceRole, customerScreen: unknown): void {
    if (role === "customer" && !readCustomerScreen(customerScreen).enabled)
        throw new HospitalityRefusal("devices.customerOff");
}

/** Takes effect on the device's next request: the server checks the role on every action. */
export async function setDeviceRole(id: string, role: DeviceRole, actorId: string): Promise<void> {
    if (role === "customer") {
        const device = await prisma.hospitalityDevice.findUnique({
            where: { id },
            select: { venueId: true }
        });
        const venue = device
            ? await prisma.hospitalityVenue.findUnique({
                  where: { id: device.venueId },
                  select: { customerScreen: true }
              })
            : null;
        refuseOffCustomer(role, venue?.customerScreen ?? null);
    }
    await prisma.hospitalityDevice.updateMany({ where: { id, revokedAt: null }, data: { role } });
    await changed(id, actorId);
}

/** Takes effect on the device's next check or discount: both read the limit on the server. */
export async function setDeviceLimits(
    id: string,
    limits: DeviceLimits,
    actorId: string
): Promise<void> {
    await prisma.hospitalityDevice.updateMany({
        where: { id, revokedAt: null },
        data: { maxOpenTables: limits.maxOpenTables, maxDiscountBp: limits.maxDiscountBp }
    });
    await changed(id, actorId);
}

/**
 * Pins a kitchen screen to one station of its venue, or frees it (null). The
 * device then shows only that station and no picker. Only a kitchen screen
 * is pinned, and only to a station of its own venue.
 */
export async function setDeviceStation(
    id: string,
    stationId: string | null,
    actorId: string
): Promise<void> {
    const device = await prisma.hospitalityDevice.findFirst({
        where: { id, revokedAt: null },
        select: { venueId: true, role: true }
    });
    if (!device) return;
    if (stationId !== null) {
        if (deviceRole(device.role) !== "kds")
            throw new HospitalityRefusal("devices.pin.notScreen");
        const station = await prisma.hospitalityStation.findFirst({
            where: { id: stationId, venueId: device.venueId },
            select: { id: true }
        });
        if (!station) throw new HospitalityRefusal("stations.gone");
    }
    await prisma.hospitalityDevice.updateMany({
        where: { id, revokedAt: null },
        data: { stationId }
    });
    await changed(id, actorId);
}

/** The station key a kitchen screen is pinned to, or null (not pinned, not a screen, or the station is gone). */
export async function pinnedStationOf(deviceId: string, venueId: string): Promise<string | null> {
    const device = await prisma.hospitalityDevice.findFirst({
        where: { id: deviceId, venueId, revokedAt: null },
        select: { stationId: true, role: true }
    });
    if (!device?.stationId || deviceRole(device.role) !== "kds") return null;
    const station = await prisma.hospitalityStation.findFirst({
        where: { id: device.stationId, venueId },
        select: { key: true }
    });
    return station?.key ?? null;
}

/** Revoked at once: its next request is refused, and nothing it queued offline is accepted. */
export async function revokeDevice(id: string, actorId: string): Promise<void> {
    await prisma.hospitalityDevice.updateMany({
        where: { id, revokedAt: null },
        data: { revokedAt: new Date() }
    });
    await changed(id, actorId);
}

/**
 * A linked device moving to another address of this same Polaris (the LAN
 * one, proven by `@polaris/core/instance-fallback` before it goes). Its
 * cookie belongs to the address it was linked on, so it asks here, with that
 * cookie, for a one-use carry secret and redeems it on the new address. The
 * secret travels in the URL fragment, which no server or log sees, lives
 * `CARRY_TTL_MS`, and only its hash is stored, in a link row already tied to
 * the device - so polling it answers "used" and it can never be approved.
 */
export async function startCarry(token: string): Promise<string | null> {
    const device = await deviceFromToken(token);
    if (!device) return null;
    const carry = newSecret();
    await prisma.hospitalityDeviceLink.create({
        data: {
            userCode: newUserCode(),
            deviceCodeHash: hashSecret(carry),
            expiresAt: new Date(Date.now() + CARRY_TTL_MS),
            approvedAt: new Date(),
            venueId: device.venueId,
            name: device.name,
            deviceId: device.id
        }
    });
    return carry;
}

/**
 * The other half, on the new address: consumes the carry (one use, even with
 * two racing requests) and gives the device a fresh token for this address.
 * The old address's token stops working, so a device holds one live token.
 */
export async function redeemCarry(
    carry: string
): Promise<{ token: string; deviceId: string } | null> {
    const link = await prisma.hospitalityDeviceLink.findUnique({
        where: { deviceCodeHash: hashSecret(carry) },
        select: { id: true, deviceId: true, expiresAt: true }
    });
    if (!link?.deviceId || link.expiresAt.getTime() <= Date.now()) return null;
    const deviceId = link.deviceId;
    const token = newSecret();
    const moved = await prisma.$transaction(async (tx) => {
        const used = await tx.hospitalityDeviceLink.deleteMany({ where: { id: link.id } });
        if (used.count === 0) return false;
        const updated = await tx.hospitalityDevice.updateMany({
            where: { id: deviceId, revokedAt: null },
            data: { tokenHash: hashSecret(token), lastSeenAt: new Date() }
        });
        return updated.count === 1;
    });
    return moved ? { token, deviceId } : null;
}
