/**
 * "This device replaces that one": which device can stand in for which, and how
 * a reference to the old one is pointed at the new.
 *
 * Pure and client-safe, so the picker offers only what the service will accept.
 */

import { deviceKind, type DeviceView } from "./device-kinds";

/** The most labels one device carries, as `labels` holds it. */
const LABELS_PER_DEVICE = 20;

/**
 * Why `old` cannot be replaced by `next`, or null when it can. One that still
 * reports online is allowed: a reset lamp's old entry often does, and the
 * picker sorts it after the gone and silent ones (`replaceable`).
 */
export function replaceIssue(
    next: Pick<DeviceView, "id" | "kind" | "gone" | "placeId">,
    old: Pick<DeviceView, "id" | "kind" | "gone" | "online" | "placeId">
): string | null {
    if (next.id === old.id) return "Choose another device to replace";
    if (next.gone) return "That device is no longer connected";
    if (deviceKind(next.kind) !== deviceKind(old.kind))
        return "A device can only replace one of the same kind";
    if (next.placeId && old.placeId && next.placeId !== old.placeId)
        return "Those devices are at different places";
    return null;
}

/** The devices `next` may replace, from the ones a screen holds. */
export function replaceable(
    next: Pick<DeviceView, "id" | "kind" | "gone" | "placeId">,
    all: readonly DeviceView[]
): DeviceView[] {
    // Gone first, then silent, then the ones still answering.
    const rank = (device: DeviceView) => (device.gone ? 0 : device.online ? 2 : 1);
    return all
        .filter((old) => replaceIssue(next, old) === null)
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The labels the new device ends up with: its own, then the old one's, within
 *  what one device may carry. */
export function mergedLabels(own: readonly string[], old: readonly string[]): string[] {
    return [...new Set([...own, ...old])].slice(0, LABELS_PER_DEVICE);
}

/**
 * A stored document with every reference to one id pointed at another. A
 * reference is a string that is exactly the id - never part of a longer one - so
 * a name that happens to contain it is left alone. `changed` is false, and the
 * same document returned, when nothing referred to it.
 */
export function swapId<T>(document: T, from: string, to: string): { value: T; changed: boolean } {
    let changed = false;
    const walk = (node: unknown): unknown => {
        if (node === from) {
            changed = true;
            return to;
        }
        if (Array.isArray(node)) return node.map(walk);
        if (node && typeof node === "object") {
            const copy: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(node)) copy[key] = walk(value);
            return copy;
        }
        return node;
    };
    const value = walk(document) as T;
    return changed ? { value, changed } : { value: document, changed };
}
