/**
 * The page coming back after the system put it to sleep.
 *
 * iOS suspends an app's web view as soon as it leaves the screen, and a
 * server-sent stream open at that moment is not told it died: on return it
 * still reads as open, delivers nothing, and fires no error, so nothing that
 * relies on it reconnecting by itself ever catches up. Chat showed no new
 * messages until a conversation was opened by hand. A phone's browser, a
 * laptop lid and a restored back-forward page are the same story.
 *
 * So a page hidden for longer than a blink, a page restored from the
 * back-forward cache, and a network that came back each count as a resume,
 * and whoever holds a stream opens it again.
 */

/** Shorter than this hidden is a glance at another app, not a sleep. */
export const RESUME_AFTER_MS = 3_000;

/** Call `listener` whenever the page resumes. Returns the unsubscribe. */
export function onResume(listener: () => void, now: () => number = Date.now): () => void {
    if (typeof document === "undefined" || typeof window === "undefined") return () => undefined;
    let hiddenAt: number | null = document.visibilityState === "hidden" ? now() : null;
    const visibility = () => {
        if (document.visibilityState === "hidden") {
            hiddenAt ??= now();
            return;
        }
        const since = hiddenAt;
        hiddenAt = null;
        if (since !== null && now() - since >= RESUME_AFTER_MS) listener();
    };
    const shown = (event: PageTransitionEvent) => {
        if (event.persisted) listener();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pageshow", shown);
    window.addEventListener("online", listener);
    return () => {
        document.removeEventListener("visibilitychange", visibility);
        window.removeEventListener("pageshow", shown);
        window.removeEventListener("online", listener);
    };
}
