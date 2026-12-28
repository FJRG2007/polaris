"use server";

/**
 * The venue admin's side of devices: approve a code, list, rename, set the
 * role and limits, revoke.
 * All of it needs `hospitality.manage`, except a linked device changing its own
 * role, which needs a manager's PIN. Every input is validated first.
 */

import * as devices from "../lib/devices";
import { approver } from "../lib/approval";
import { HospitalityRefusal, invalid, outcome, type Outcome } from "../lib/outcome";
import { scoped } from "../lib/reach";
import { venueOnly } from "../model/order-schemas";
import {
    approveDeviceInput,
    deviceLimitsInput,
    deviceOnly,
    deviceRoleInput,
    deviceStationInput,
    ownDeviceRoleInput,
    renameDeviceInput
} from "../model/device-schemas";

export async function listDevicesAction(
    raw: unknown
): Promise<Outcome<{ devices: devices.DeviceView[] }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.settings.read", scoped(input.data, async () => ({
        devices: await devices.listDevices(input.data.venueId)
    })));
}

export async function approveDeviceAction(raw: unknown): Promise<Outcome<object>> {
    const input = approveDeviceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await devices.approveLink(input.data, user.id), {}))
    );
}

export async function renameDeviceAction(raw: unknown): Promise<Outcome<object>> {
    const input = renameDeviceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await devices.renameDevice(input.data.id, input.data.name, user.id), {}), { deviceId: input.data.id })
    );
}

export async function revokeDeviceAction(raw: unknown): Promise<Outcome<object>> {
    const input = deviceOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await devices.revokeDevice(input.data.id, user.id), {}), { deviceId: input.data.id })
    );
}

export async function setDeviceRoleAction(raw: unknown): Promise<Outcome<object>> {
    const input = deviceRoleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await devices.setDeviceRole(input.data.id, input.data.role, user.id), {}), { deviceId: input.data.id })
    );
}

export async function setDeviceStationAction(raw: unknown): Promise<Outcome<object>> {
    const input = deviceStationInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (
            await devices.setDeviceStation(input.data.id, input.data.stationId, user.id),
            {}
        ), { deviceId: input.data.id, stationId: input.data.stationId })
    );
}

export async function setDeviceLimitsAction(raw: unknown): Promise<Outcome<object>> {
    const input = deviceLimitsInput.safeParse(raw);
    if (!input.success) return invalid();
    const { id, ...limits } = input.data;
    return outcome(
        "hospitality.settings.write",
        scoped(input.data, async (user) => (await devices.setDeviceLimits(id, limits, user.id), {}), { deviceId: input.data.id })
    );
}

/** This device changes its own role, on a manager's PIN (a signed-in manager needs none). */
export async function setOwnDeviceRoleAction(raw: unknown): Promise<Outcome<object>> {
    const input = ownDeviceRoleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.venues.read", async (user) => {
        if (!user.device || !user.venueId) throw new HospitalityRefusal("devices.notAllowed");
        await approver(user, input.data.pin)(user.venueId);
        await devices.setDeviceRole(user.id, input.data.role, user.id);
        return {};
    });
}
