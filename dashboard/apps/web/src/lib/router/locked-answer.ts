/**
 * What the Router screens do when an API route refuses them because the app is
 * behind the PIN: the same place a locked screen or action sends its reader.
 */

import { appLockHref } from "@/lib/app-locks";

/** Open the unlock screen for a locked refusal, to come back to this screen. */
export function openLockScreen(status: number | undefined, body: unknown): void {
    if (status !== 423 || !(body as { locked?: unknown } | null)?.locked) return;
    window.location.assign(
        appLockHref("router", `${window.location.pathname}${window.location.search}`)
    );
}
