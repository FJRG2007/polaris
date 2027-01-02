/**
 * Keeps the sign-in on the disk as it changes. Chromium writes cookies out every
 * thirty seconds, and the session's rotating one is replaced every ten minutes: a
 * computer switched off inside that window came back holding the one before, which
 * the server refuses, and its owner was signed out (BUG-0572).
 */

import type { Cookie, Cookies } from "electron";

/** Several cookies arrive with one answer, and go out in one write. */
export const SETTLE_MS = 200;

/** Writes every change to a Polaris cookie out at once. Returns the write itself,
 *  for the moment the app closes. */
export function keepSignInOnDisk(cookies: Pick<Cookies, "on" | "flushStore">): () => void {
    let waiting: ReturnType<typeof setTimeout> | null = null;
    const write = () => {
        if (waiting) clearTimeout(waiting);
        waiting = null;
        // A full disk or a closing app: Chromium still tries again by itself.
        void cookies.flushStore().catch(() => undefined);
    };
    cookies.on("changed", (_event: unknown, cookie: Pick<Cookie, "name">) => {
        if (/^(__Host-|__Secure-)?polaris\./.test(cookie.name)) waiting ??= setTimeout(write, SETTLE_MS);
    });
    return write;
}
