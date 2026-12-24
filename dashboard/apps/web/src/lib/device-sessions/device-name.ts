/**
 * The name the account gives one of its devices on the sessions screen, read
 * the same way in the dialog and in the action: trimmed, inner runs of space
 * made one, control characters dropped. Empty means "no name of my own", which
 * puts the detected one back. Shared by server and client code.
 */

import { z } from "zod";

export const DEVICE_NAME_MAX = 60;

export function normalizeDeviceName(value: string): string {
    return value
        .replace(/[\p{Cc}\p{Cf}]/gu, "")
        .replace(/\s+/g, " ")
        .trim();
}

export const deviceNameSchema = z
    .string()
    .max(500)
    .transform(normalizeDeviceName)
    .pipe(z.string().max(DEVICE_NAME_MAX));

/** What Polaris detected a device to be: the computer's own name, else its system and browsers. */
export function detectedDeviceName(device: {
    label: string | null;
    os: string | null;
    browsers: readonly string[];
}): string | null {
    if (device.label) return device.label;
    const browsers = device.browsers.map((word) => word.charAt(0).toUpperCase() + word.slice(1));
    return [device.os, ...browsers].filter(Boolean).join(" - ") || null;
}
