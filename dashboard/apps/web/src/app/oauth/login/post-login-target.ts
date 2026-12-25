import { safeRedirect } from "@/lib/safe-redirect";

/**
 * Where a finished sign-in lands. Shared by every way in on this screen - the
 * password, a passkey, a scanned code - so they all honor the same handoff.
 *
 * Read from window.location rather than useSearchParams so the callers do not
 * each need a Suspense boundary, and only ever a same-origin relative path: the
 * parameter is the caller's to write, and following it anywhere else would make
 * the sign-in screen an open redirect.
 *
 * With nothing to honor it lands on the dashboard root, which resolves the
 * starting point this account's role actually opens - not every account has
 * Drive, and one that has nothing still has to land somewhere.
 */
export function postLoginTarget(): string {
    return safeRedirect(new URLSearchParams(window.location.search).get("redirect"));
}

/** What a sign-in screen moves with. */
export interface SignInRouter {
    push(href: string): void;
    refresh(): void;
}

/**
 * Go where a finished sign-in lands.
 *
 * Inside the phone app (`window.polarisMobile`) it is a whole page load rather
 * than the router's: its web view left the screen blank after the router moved
 * on from the sign-in page, until the app was closed and opened again - which
 * is a whole page load with the new session. A browser keeps the faster move.
 */
export function landAfterSignIn(router: SignInRouter, target: string = postLoginTarget()): void {
    // A route handler is not a page: the router cannot move to it, only the browser.
    if (typeof window !== "undefined" && ("polarisMobile" in window || target.startsWith("/api/"))) {
        window.location.assign(target);
        return;
    }
    router.push(target);
    router.refresh();
}

/** Re-exported so the sign-in page keeps one import for both halves of the rule. */
export { safeRedirect };
