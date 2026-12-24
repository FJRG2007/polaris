/**
 * Whether this window is a Polaris Desktop for Windows that has fallen far
 * behind the newest release, and so is not going to catch up by itself.
 *
 * The app updates itself, so one release behind is the app's own business and
 * is never mentioned here. Several behind means its updater is not getting
 * through on that computer (an antivirus holding Squirrel, a copy not installed
 * by the installer, a rate-limited address) and nothing in the app can say so
 * from inside: the page is the one thing every version of the app draws fresh.
 * Read from the User-Agent the app already sends (`Polaris/<version> ...
 * Electron/<version>`), so it needs no bridge an old app lacks.
 */

import { compareVersions, polarisAppOf } from "@/lib/chat/e2ee/client-version";

/** How many releases behind before the app is called stuck rather than late. */
export const STALE_AFTER_RELEASES = 5;

export interface StaleDesktop {
    readonly current: string;
    readonly latest: string;
}

/** The running version and the newest one, or null when this is not a Windows
 *  desktop app that is stuck behind it. */
export function staleDesktop(userAgent: string | null | undefined, latest: string | null | undefined): StaleDesktop | null {
    if (!userAgent || !latest) return null;
    const found = polarisAppOf(userAgent);
    if (!found || found.app !== "desktop" || !/\bWindows\b/.test(userAgent)) return null;
    if (compareVersions(found.version, latest) >= 0) return null;
    const [aMajor = 0, aMinor = 0, aPatch = 0] = found.version.split(".").map(Number);
    const [bMajor = 0, bMinor = 0, bPatch = 0] = latest.split(".").map(Number);
    const behind = aMajor !== bMajor || aMinor !== bMinor || bPatch - aPatch >= STALE_AFTER_RELEASES;
    return behind ? { current: found.version, latest } : null;
}
