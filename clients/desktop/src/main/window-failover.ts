/**
 * When the main window goes to the same Polaris on its local address, and when
 * it comes back. Pure, with no `electron` import, so the rules are tested
 * without a runtime.
 *
 * The address itself is picked by the failover in `polaris-api` (see
 * `@polaris/core/instance-fallback`): an alternate is used only after it signed
 * a fresh challenge with the instance key learned over the usual address, and
 * only over TLS this computer trusts - the system's roots, or the instance's own
 * local CA learned over the usual address (`local-ca-pin`). Nothing here
 * accepts a certificate; an alternate whose certificate is neither is never
 * proven, so the window never goes there.
 */

import { isServerUrl } from "./navigation";
import { isCertificateError, netErrorCode } from "./reachability";

/** Chromium's codes for an address that did not answer at all - the internet, DNS or the route to it is gone. */
const UNANSWERED: ReadonlySet<string> = new Set([
    "ERR_NAME_NOT_RESOLVED",
    "ERR_NAME_RESOLUTION_FAILED",
    "ERR_INTERNET_DISCONNECTED",
    "ERR_NETWORK_CHANGED",
    "ERR_CONNECTION_REFUSED",
    "ERR_CONNECTION_RESET",
    "ERR_CONNECTION_CLOSED",
    "ERR_CONNECTION_FAILED",
    "ERR_CONNECTION_TIMED_OUT",
    "ERR_TIMED_OUT",
    "ERR_ADDRESS_UNREACHABLE",
    "ERR_NETWORK_UNREACHABLE",
    "ERR_PROXY_CONNECTION_FAILED",
    "ERR_TUNNEL_CONNECTION_FAILED"
]);

/**
 * Whether a failed load is the address not answering, which another address of
 * the same Polaris may get around. A certificate error is not: that address did
 * answer, with something this computer does not trust.
 */
export function triggersFailover(code: string | null): boolean {
    return code !== null && !isCertificateError(code) && UNANSWERED.has(code);
}

/** What to do with a failed load of the main window. */
export type FailedLoad = "ignore" | "failover" | "error";

/**
 * A `did-fail-load` of the main frame, given the origin the window is on now.
 * -3 is a load another one replaced (a redirect, a click): nothing wrong.
 */
export function failedLoadStep(code: number, description: string, url: string, active: string): FailedLoad {
    if (code === -3 || !isServerUrl(url, active)) return "ignore";
    return triggersFailover(netErrorCode(description)) ? "failover" : "error";
}

/**
 * The same place - path, query and hash - on `origin`, or null for a URL that
 * cannot be read. Moves only within the one Polaris: the caller passes an
 * origin the failover proved.
 */
export function samePlaceOn(url: string, origin: string): string | null {
    try {
        const from = new URL(url);
        const to = new URL(origin);
        if (!["http:", "https:"].includes(from.protocol) || !["http:", "https:"].includes(to.protocol)) return null;
        return `${to.origin}${from.pathname}${from.search}${from.hash}`;
    } catch {
        return null;
    }
}

/**
 * The one origin Polaris windows may be on: the proven alternate while the
 * window is on it, otherwise the usual address. Never both.
 */
export function activeOrigin(primary: string | null, alternate: string | null): string | null {
    if (!primary) return null;
    return alternate ?? primary;
}

/** What a recheck of the usual address means for a window on an alternate. */
export type BackStep = "stay" | "now" | "on-blur";

/** How many rechecks in a row the usual address has to answer before the window
 *  goes back: one answer after an outage is often the line still settling, and
 *  going back on it would bounce the window between the two addresses. */
export const ANSWERS_BEFORE_BACK = 2;
/** How long the person has to leave the computer alone before a window they
 *  are on goes back without waiting for them to leave it. */
export const IDLE_BEFORE_BACK_MS = 20_000;

/**
 * The failover answered `resolved` on its recheck, after `answers` rechecks in a
 * row (this one included) found the usual address answering. Back to it once it
 * has answered `ANSWERS_BEFORE_BACK` times: at once when the window is not in
 * use or the computer has been left alone, otherwise as soon as the person
 * leaves the window, so a form being typed is not reloaded under them.
 */
export function backStep(resolved: string, primary: string, focused: boolean, answers = ANSWERS_BEFORE_BACK, idleMs = 0): BackStep {
    if (resolved !== primary || answers < ANSWERS_BEFORE_BACK) return "stay";
    return focused && idleMs < IDLE_BEFORE_BACK_MS ? "on-blur" : "now";
}

/** The window title while on an alternate: the page's own, then the words. */
export function titleWith(title: string, words: string | null): string {
    if (!words) return title;
    const base = title.trim();
    return base ? `${base} - ${words}` : words;
}

/**
 * Mark a refused certificate in a thrown `net.fetch` error the way the failover
 * reads one (`isCertificateFailure`, which knows Node's codes), so a local
 * address that failed only on its certificate is reported as untrusted rather
 * than as not answering. Answers the same error.
 */
export function markCertificateFailure(caught: unknown): unknown {
    if (caught && typeof caught === "object" && isCertificateError(netErrorCode(String(caught)))) {
        Object.assign(caught, { code: "CERT_UNTRUSTED" });
    }
    return caught;
}

/** The tickets the dashboard page keeps for the other addresses of its Polaris
 *  (`apps/web/src/lib/local-address.ts`, `HANDOFF_KEY`), as read out of the page. */
export type HandoffTickets = Readonly<Record<string, { readonly ticket: string; readonly expiresAt: number }>>;

/** Where the page keeps them, in its own `sessionStorage`. */
export const HANDOFF_STORAGE_KEY = "polaris.handoff";

/** Read what the page stored, or null for anything else. Never throws. */
export function readHandoffTickets(raw: unknown): HandoffTickets | null {
    if (typeof raw !== "string") return null;
    try {
        const held = JSON.parse(raw) as { tickets?: unknown };
        if (!held || typeof held.tickets !== "object" || held.tickets === null) return null;
        const tickets: Record<string, { ticket: string; expiresAt: number }> = {};
        for (const [origin, one] of Object.entries(held.tickets as Record<string, unknown>)) {
            const entry = one as { ticket?: unknown; expiresAt?: unknown } | null;
            if (typeof entry?.ticket === "string" && typeof entry.expiresAt === "number" && entry.ticket.length <= 1024) {
                tickets[origin] = { ticket: entry.ticket, expiresAt: entry.expiresAt };
            }
        }
        return tickets;
    } catch {
        return null;
    }
}

/**
 * The load that moves the window to the proven alternate `to` signed in: a POST of
 * the ticket the page was given for exactly that origin to its redeem route, which
 * answers with the session cookie and a redirect to the same place. Null when
 * there is no ticket in date for `to` - the window then moves as before, and the
 * person signs in there. Only ever called with an alternate the failover proved.
 */
export function signedInLoad(
    to: string,
    from: string,
    tickets: HandoffTickets | null,
    now: number = Date.now(),
    carry = ""
): { readonly url: string; readonly body: string } | null {
    const held = tickets?.[to];
    if (!held || held.expiresAt <= now) return null;
    let path = "/";
    try {
        const url = new URL(from);
        path = `${url.pathname}${url.search}`;
    } catch {
        // An unreadable place lands on the front page.
    }
    return {
        // The hand-over rides in the fragment, which survives the redirect and never
        // reaches a server (`receiveCarry` on the page reads it back).
        url: `${to}/api/instance/handoff/redeem${carry}`,
        body: new URLSearchParams({ ticket: held.ticket, to: path }).toString()
    };
}

/** How often an open window on the usual address checks that it still answers. */
export const OPEN_PAGE_CHECK_MS = 15_000;

/** The fragment the page encodes its hand-over in (`CARRY_FRAGMENT` in the web app). */
const CARRY_FRAGMENT = "#polaris-carry=";
/** A hand-over larger than this is dropped rather than put in a URL. */
const CARRY_MAX = 64 * 1024;

/**
 * Asked of an open page before the window moves it: whether nothing on it would
 * be lost by leaving (`window.polarisMoveCheck` in the web app), and what its
 * screen hands over. A page without the check - an older dashboard - answers null.
 */
export const MOVE_CHECK_SCRIPT = `(async () => {
    const check = window.polarisMoveCheck;
    if (!check || typeof check.safe !== "function") return null;
    if (!check.safe()) return { safe: false, carry: "" };
    return { safe: true, carry: await check.carry() };
})()`;

/** Read the page's answer. Anything unexpected is "not safe"; a malformed hand-over is dropped. */
export function readMoveCheck(raw: unknown): { readonly safe: boolean; readonly carry: string } {
    if (!raw || typeof raw !== "object") return { safe: false, carry: "" };
    const { safe, carry } = raw as { safe?: unknown; carry?: unknown };
    if (safe !== true) return { safe: false, carry: "" };
    const valid =
        typeof carry === "string" &&
        carry.length <= CARRY_MAX &&
        carry.startsWith(CARRY_FRAGMENT) &&
        /^[A-Za-z0-9_-]*$/.test(carry.slice(CARRY_FRAGMENT.length));
    return { safe: true, carry: valid ? carry : "" };
}
