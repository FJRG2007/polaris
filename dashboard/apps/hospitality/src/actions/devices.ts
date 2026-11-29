"use server";

/**
 * The venue admin's side of devices: approve a code, list, rename, set the
 * role, revoke.
 * All of it needs `hospitality.manage`. Every input is validated first.
 */

import * as devices from "../lib/devices";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { venueOnly } from "../model/order-schemas";
import { approveDeviceInput, deviceOnly, deviceRoleInput, renameDeviceInput } from "../model/device-schemas";

export async function listDevicesAction(raw: unknown): Promise<Outcome<{ devices: devices.DeviceView[] }>> {
    const input = venueOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => ({ devices: await devices.listDevices(input.data.venueId) }));
}

export async function approveDeviceAction(raw: unknown): Promise<Outcome<object>> {
    const input = approveDeviceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async (user) => (await devices.approveLink(input.data, user.id), {}));
}

export async function renameDeviceAction(raw: unknown): Promise<Outcome<object>> {
    const input = renameDeviceInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async (user) => (await devices.renameDevice(input.data.id, input.data.name, user.id), {}));
}

export async function revokeDeviceAction(raw: unknown): Promise<Outcome<object>> {
    const input = deviceOnly.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async (user) => (await devices.revokeDevice(input.data.id, user.id), {}));
}

export async function setDeviceRoleAction(raw: unknown): Promise<Outcome<object>> {
    const input = deviceRoleInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async (user) => (await devices.setDeviceRole(input.data.id, input.data.role, user.id), {}));
}
