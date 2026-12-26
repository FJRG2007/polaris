/**
 * The loop breaker for the sign-in screen. A browser sent here again and again
 * with the same destination is going round in circles, whatever the cause; the
 * screen then stops sending it on, instead of letting the browser give up with
 * "too many redirects". Counted in a cookie by the middleware, which keeps it
 * free of the database and works for every cause, including ones not yet found.
 */

/** The middleware's verdict to the sign-in page. Never believed from a browser. */
export const LOGIN_LOOP_HEADER = "x-polaris-login-loop";
export const LOGIN_LOOP_COOKIE = "polaris.login_loop";
/** Page loads of one destination inside the window that make a loop. A browser
 *  gives up after 20 redirects, ten rounds here, so this trips first. */
export const LOGIN_LOOP_LIMIT = 8;
export const LOGIN_LOOP_WINDOW_S = 30;

/** Whether the browser is loading a whole page, rather than a script asking. A
 *  plain-HTTP address sends no fetch metadata, so what it accepts is read. */
export function isPageLoad(headers: Headers): boolean {
    const mode = headers.get("sec-fetch-mode");
    if (mode) return mode === "navigate" && headers.get("sec-fetch-dest") === "document";
    return headers.get("accept")?.includes("text/html") === true;
}

export interface LoginHit {
    /** The cookie to keep, or null to forget the count. */
    readonly cookie: string | null;
    /**
     * Null when this is no loop. Otherwise whether the session may be ended: not
     * for a chain another site started, which could be used to sign people out.
     */
    readonly loop: "end" | "show" | null;
}

/** Count one page load of the sign-in screen for `target`. */
export function loginHit(
    held: string | undefined,
    target: string,
    site: string | null,
    now: number
): LoginHit {
    const key = encodeURIComponent(target).slice(0, 256);
    const [count, since, ...rest] = (held ?? "").split("|");
    const running =
        rest.join("|") === key && now - Number(since) < LOGIN_LOOP_WINDOW_S * 1000;
    const hits = running ? Number(count) + 1 : 1;
    if (hits >= LOGIN_LOOP_LIMIT) {
        const foreign = site === "cross-site" || site === "same-site";
        return { cookie: null, loop: foreign ? "show" : "end" };
    }
    return { cookie: `${hits}|${running ? since : now}|${key}`, loop: null };
}
