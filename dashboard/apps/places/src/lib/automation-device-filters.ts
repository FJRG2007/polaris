/**
 * Which devices each picker in an automation offers. Shared by the server,
 * which turns a filter into the kinds it asks the database for, and the screen,
 * which judges the devices it already holds.
 */

import * as kinds from "./device-kinds";
import * as auto from "./automation-kinds";
import type { DeviceView } from "./device-kinds";

export const DEVICE_FILTERS = [
    "any",
    "watchable",
    "sensor",
    "operable",
    "sameKind",
    "mirrorable",
    "temperature"
] as const;
export type DeviceFilter = (typeof DEVICE_FILTERS)[number];

/** The most ids one lookup answers, and one search leaves out. */
export const DEVICE_LOOKUP_MAX = 500;

/** Whether a device can be told to do anything a step could ask. */
export function operable(device: DeviceView): boolean {
    return device.controllable && auto.stepActionsFor(device.kind).length > 0;
}

/** Whether a device has anything a trigger, a condition or a wait can watch. */
export function watchable(device: DeviceView): boolean {
    return kinds.deviceKind(device.kind) === "sensor" || auto.watchedStates(device.kind).length > 0;
}

/** The kinds a filter can be answered by, and whether it also needs the device
 *  to take orders. `temperature` is narrowed further by the reading. */
export function filterKinds(filter: DeviceFilter): {
    kinds: readonly kinds.DeviceKind[];
    controllable: boolean;
} {
    const all = kinds.DEVICE_KINDS;
    const acts = all.filter((kind) => auto.stepActionsFor(kind).length > 0);
    switch (filter) {
        case "watchable":
            return {
                kinds: all.filter(
                    (kind) => kind === "sensor" || auto.watchedStates(kind).length > 0
                ),
                controllable: false
            };
        case "sensor":
        case "temperature":
            return { kinds: all.filter(auto.measures), controllable: false };
        case "operable":
            return { kinds: acts, controllable: true };
        case "mirrorable":
            return {
                kinds: acts.filter((kind) => auto.stepAllowed(kind, auto.MIRROR)),
                controllable: true
            };
        default:
            return { kinds: all, controllable: false };
    }
}

export function matchesFilter(device: DeviceView, filter: DeviceFilter, kind?: string): boolean {
    if (kind && kinds.deviceKind(device.kind) !== kinds.deviceKind(kind)) return false;
    if (filter === "temperature") return auto.temperatureSources(device, []).length > 0;
    const asked = filterKinds(filter);
    if (asked.controllable && !device.controllable) return false;
    return asked.kinds.includes(kinds.deviceKind(device.kind));
}

/** Every device a definition, or a node's block, names. */
export function referencedDeviceIds(value: unknown, found = new Set<string>()): string[] {
    if (Array.isArray(value)) {
        for (const each of value) referencedDeviceIds(each, found);
    } else if (value && typeof value === "object") {
        const node = value as Record<string, unknown>;
        if (typeof node.deviceId === "string" && node.deviceId) found.add(node.deviceId);
        if (node.kind === "device" && typeof node.id === "string" && node.id) found.add(node.id);
        for (const each of Object.values(node)) referencedDeviceIds(each, found);
    }
    return [...found];
}
