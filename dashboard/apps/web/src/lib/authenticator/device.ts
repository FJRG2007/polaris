/**
 * Which device is reading the "add an authenticator" step, so the guide offers
 * the right stores. Pure: the caller hands over the facts the browser reports,
 * which keeps the mapping testable without a window.
 *
 * Handheld detection is the one the chat already uses; the app markers are the
 * user-agent tokens the desktop and phone apps add to their own pages.
 */

import { isHandheld, type HandheldFacts } from "@/app/(app)/chat/handheld";

export type DevicePlatform = "ios" | "android" | "desktop";

export interface DeviceInfo {
    platform: DevicePlatform;
    /** A phone or tablet, in a browser or inside the phone app. */
    handheld: boolean;
    /** Inside the Polaris desktop app. */
    inDesktopApp: boolean;
    /** Inside the Polaris phone app. */
    inPhoneApp: boolean;
}

export function detectDevice(facts: HandheldFacts | null): DeviceInfo {
    const agent = facts?.userAgent ?? "";
    const inPhoneApp = /\bPolarisMobile\/\S+\s+\((?:Android|iOS)\)/.test(agent);
    const inDesktopApp = !inPhoneApp && /\bPolaris\/\S+/.test(agent) && /Electron\//.test(agent);
    const ios =
        /iPhone|iPad|iPod|\(iOS\)/i.test(agent) ||
        (/Macintosh/.test(agent) && (facts?.touchPoints ?? 0) > 1);
    const android = !ios && /Android/i.test(agent);
    return {
        platform: ios ? "ios" : android ? "android" : "desktop",
        handheld: isHandheld(facts),
        inDesktopApp,
        inPhoneApp
    };
}
