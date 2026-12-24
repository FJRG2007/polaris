/**
 * What the installed apps know the router's devices as. A camera one of them
 * already follows is a camera here too: its type and its name come from there, and
 * the screen links to it. Core names no app: it asks the app extension registry,
 * once per read of the router, for all the devices at once.
 *
 * Server-only.
 */

import type { DeviceKind } from "./device-kind";
import type { Client, ListedType } from "./merge";
import type { AppLanDevice } from "@/lib/app-extensions/types";

/** The router's kind for each finer type an app can name; what it has no word for is a smart device. */
const KINDS: Readonly<Record<ListedType, DeviceKind>> = {
    camera: "camera",
    tv: "tv",
    speaker: "speaker",
    plug: "iot",
    light: "iot",
    lock: "iot",
    climate: "iot",
    sensor: "iot",
    appliance: "iot",
    device: "iot"
};

export type NamedLanDevice = AppLanDevice & { readonly app: string };

/** Lays what the apps know over the list. Pure. A name given in the Router wins. */
export function applyListings(
    clients: readonly Client[],
    found: readonly NamedLanDevice[]
): Client[] {
    const byMac = new Map<string, NamedLanDevice>();
    for (const one of found) if (!byMac.has(one.mac)) byMac.set(one.mac, one);
    return clients.map((client) => {
        const one = byMac.get(client.mac);
        if (!one) return client;
        return {
            ...client,
            name: client.customName || one.name || client.name,
            device:
                one.type === null
                    ? client.device
                    : { kind: KINDS[one.type], os: client.device.os, model: null, basis: "app" },
            listed: { app: one.app, name: one.name, type: one.type, href: one.href }
        };
    });
}

/** The list with what the apps know; the list as it was when they cannot say. */
export async function withAppDevices(clients: readonly Client[]): Promise<readonly Client[]> {
    try {
        const { appLanDevices } = await import("@/lib/app-extensions/registry");
        const found = await appLanDevices(
            clients
                .filter((one) => !one.line)
                .map((one) => ({ mac: one.mac, ip: one.online ? one.ip : null }))
        );
        return found.length === 0 ? clients : applyListings(clients, found);
    } catch (error) {
        console.warn("polaris: the apps could not say what the router's devices are:", error);
        return clients;
    }
}
