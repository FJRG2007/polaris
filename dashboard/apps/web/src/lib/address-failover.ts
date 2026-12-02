/**
 * When a tab leaves the public domain for the same Polaris on the local network,
 * and when it goes back. Pure, so the rules are tested without a page.
 *
 * The rules are the ones the clients that do this well converged on: Plex prefers
 * whichever of its connections answers and drops back the moment the better one
 * returns, and the desktop app here (`clients/desktop/src/main/window-failover.ts`)
 * waits for the usual address to answer more than once before it goes back, so a
 * line still settling does not bounce the window between two addresses.
 *
 * - Away: only once the domain has stayed silent for a few probes (a blip is not
 *   an outage), only to an address that proved it is this Polaris and that this
 *   tab holds a ticket for (so the reader arrives signed in), never while an update
 *   rolls over (the local address is the same server, going down with it), and only
 *   when nothing on the page would be lost by leaving it.
 * - Back: only a tab a move brought here, once the domain has answered as this
 *   Polaris several times in a row, and again only when nothing would be lost.
 *
 * Inside the desktop app neither happens here: the app moves the whole window
 * itself, asking the page first (`window.polarisMoveCheck`).
 */

/** Unanswered probes in a row before the domain counts as gone. */
export const FAILURES_BEFORE_MOVE = 2;
/** And for at least this long, so two quick refusals a moment apart are not an outage. */
export const DOWN_BEFORE_MOVE_MS = 5_000;
/** How often a tab on the local address asks whether the domain is back. */
export const BACK_CHECK_MS = 10_000;
/** Answers in a row from the domain before going back to it. */
export const ANSWERS_BEFORE_BACK = 3;

export interface AwayInput {
    /** Whether the domain this tab is on answers. */
    readonly reachable: boolean;
    readonly failures: number;
    readonly downSince: number | null;
    readonly now: number;
    readonly updating: boolean;
    readonly desktop: boolean;
    /** The address found for this Polaris, if any. */
    readonly offer: { readonly proven: boolean } | null;
    /** Whether this tab holds a ticket in date for that address. */
    readonly ticket: boolean;
    /** Whether leaving the page now would lose nothing (`safeToReload`). */
    readonly safe: boolean;
}

/**
 * - `none`: nothing to do by itself; whatever is offered is the reader's click.
 * - `wait`: it will go, once the domain has been silent long enough.
 * - `hold`: it would go now, but something on the page would be lost.
 * - `move`: go.
 */
export type FailoverStep = "none" | "wait" | "hold" | "move";

export function awayStep(input: AwayInput): FailoverStep {
    if (input.reachable || input.updating || input.desktop) return "none";
    if (!input.offer?.proven || !input.ticket) return "none";
    const downFor = input.downSince === null ? 0 : input.now - input.downSince;
    if (input.failures < FAILURES_BEFORE_MOVE || downFor < DOWN_BEFORE_MOVE_MS) return "wait";
    return input.safe ? "move" : "hold";
}

export interface BackInput {
    /** The address a move brought this tab from, already checked to be this Polaris's. */
    readonly home: string | null;
    /** Answers in a row from `home`, this check included. */
    readonly answers: number;
    readonly updating: boolean;
    readonly desktop: boolean;
    readonly safe: boolean;
}

export function backStep(input: BackInput): FailoverStep {
    if (!input.home || input.updating || input.desktop) return "none";
    if (input.answers < ANSWERS_BEFORE_BACK) return "wait";
    return input.safe ? "move" : "hold";
}

/** What the browser lets a page on the public domain do on the local network. */
export type LocalNetworkAccess = "granted" | "prompt" | "denied" | "unknown";

/**
 * Chrome (142 on) asks the reader before a public page may reach an address on
 * their own network ("Local Network Access"). The state is read with the granular
 * name; the legacy combined name is never queried, since Chrome's guide says it can
 * crash older renderers
 * (https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access).
 * A browser that does not know the name does not gate such requests: `unknown`.
 */
export async function localNetworkAccess(): Promise<LocalNetworkAccess> {
    try {
        const status = await navigator.permissions.query({ name: "local-network" as PermissionName });
        const state = status.state;
        return state === "granted" || state === "prompt" || state === "denied" ? state : "unknown";
    } catch {
        return "unknown";
    }
}
