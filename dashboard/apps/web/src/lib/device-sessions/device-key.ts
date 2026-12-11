/**
 * The per-account key a claimed device id becomes, and the one question the
 * sign-in paths ask of it: is this device blocked. Kept apart from
 * `./device-block` so the session guard, the device sign-in and the API key
 * check import nothing but the database for it.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { headers } from "next/headers";
import { createHash, createHmac } from "node:crypto";
import { cookieTransport } from "@polaris/core/host-cookies";
import { heldBrowserMark } from "@/lib/device-sessions/browser-mark";
import { DEVICE_ID_HEADER, DEVICE_NAME_HEADER, readDeviceId, readDeviceName } from "@polaris/core";

/** The per-account key for a claimed device id, or null when there is no
 *  well-formed claim. */
export function deviceKeyFor(userId: string, claim: string | null | undefined): string | null {
    const id = readDeviceId(claim);
    if (!id) return null;
    return createHash("sha256").update(`${userId}\u0000${id}`).digest("hex");
}

/** The device a request claims through Polaris Desktop's headers. Nulls when it
 *  claims none, or outside a request. */
export async function requestDeviceClaim(): Promise<{ id: string | null; name: string | null }> {
    try {
        const sent = await headers();
        return {
            id: readDeviceId(sent.get(DEVICE_ID_HEADER)),
            name: readDeviceName(sent.get(DEVICE_NAME_HEADER), true)
        };
    } catch {
        return { id: null, name: null };
    }
}

/** A device key as a caller hands it back: the same shape `deviceKeyFor` makes. */
export const DEVICE_KEY_PATTERN = /^[a-f0-9]{64}$/;

/** Whether this account blocked the device. False for a request with no key. */
export async function isDeviceBlocked(userId: string, deviceKey: string | null): Promise<boolean> {
    if (!deviceKey) return false;
    const row = await prisma.blockedDevice.findUnique({
        where: { userId_deviceKey: { userId, deviceKey } },
        select: { id: true }
    });
    return row !== null;
}

/** Which physical browser and computer a session lives in, as stored on it. */
export interface DeviceMarks {
    readonly browserMark: string | null;
    readonly machineMark: string | null;
}

/**
 * What a browser's mark cookie or Polaris Desktop's raw device id is stored as:
 * an HMAC under the auth secret every install already has, each under its own
 * label. Unlike `deviceKeyFor` it is the same on every account - that is the
 * point, it is what links two accounts' sessions on one device - so it is kept
 * keyed: the database alone cannot be matched against a device id.
 */
export function deviceMark(kind: "browser" | "machine", value: string): string {
    return createHmac("sha256", loadEnv().POLARIS_AUTH_SECRET)
        .update(`device-mark:${kind}\u0000${value}`)
        .digest("hex");
}

/** The marks a session should be updated to: those presented that differ from
 *  the ones it holds. Null when nothing changes; a mark not presented is kept. */
export function changedMarks(
    held: Partial<DeviceMarks>,
    presented: DeviceMarks
): Partial<DeviceMarks> | null {
    const changes: { browserMark?: string; machineMark?: string } = {};
    if (presented.browserMark && presented.browserMark !== held.browserMark)
        changes.browserMark = presented.browserMark;
    if (presented.machineMark && presented.machineMark !== held.machineMark)
        changes.machineMark = presented.machineMark;
    return Object.keys(changes).length > 0 ? changes : null;
}

/** The marks this request carries: the browser's cookie and the desktop's
 *  claimed id. Nulls for what it does not carry, and outside a request. */
export async function requestDeviceMarks(deviceId: string | null): Promise<DeviceMarks> {
    try {
        const sent = await headers();
        const browser = heldBrowserMark(
            sent.get("cookie"),
            cookieTransport(sent, loadEnv().POLARIS_SECURE_COOKIES)
        );
        const machine = readDeviceId(deviceId);
        return {
            browserMark: browser ? deviceMark("browser", browser) : null,
            machineMark: machine ? deviceMark("machine", machine) : null
        };
    } catch {
        return { browserMark: null, machineMark: null };
    }
}
