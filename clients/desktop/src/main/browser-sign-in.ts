/**
 * Signing this app in through the system browser (`/oauth/desktop` on the
 * instance), the way a native app does OAuth (RFC 8252 with PKCE, RFC 7636).
 *
 * The app keeps a secret verifier and sends the browser only its SHA-256 and a
 * random state. The browser signs in - with a passkey this app's window cannot
 * reach, on the address it was made for - and hands back a one-time code on
 * `polaris://signin`. The code is only taken when its state is the one this
 * app is waiting for, and is traded with the verifier from the app's own window,
 * so a code another program catches on the way is useless without it.
 *
 * Pure, with no `electron` import, so it is tested without a runtime.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** How long the app waits for the browser to come back. */
export const BROWSER_SIGN_IN_TTL_MS = 10 * 60_000;

/** One sign-in waiting in the browser. */
export interface BrowserSignIn {
    readonly server: string;
    readonly verifier: string;
    readonly challenge: string;
    readonly state: string;
    readonly startedAt: number;
}

/** What a `polaris://signin` link hands back. */
export interface SignInLink {
    readonly code: string;
    readonly state: string;
}

const CODE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{16,128}$/;

/** Start one: a fresh verifier and state for the Polaris at `server`. */
export function startBrowserSignIn(server: string, now: number = Date.now()): BrowserSignIn {
    const verifier = randomBytes(32).toString("base64url");
    return {
        server,
        verifier,
        challenge: createHash("sha256").update(verifier).digest("base64url"),
        state: randomBytes(24).toString("base64url"),
        startedAt: now
    };
}

/** The page the browser is sent to. */
export function browserSignInUrl(flow: BrowserSignIn): string {
    const url = new URL("/oauth/desktop", flow.server);
    url.searchParams.set("challenge", flow.challenge);
    url.searchParams.set("state", flow.state);
    return url.toString();
}

/** A `polaris://signin` link, or null when the value is not one. */
export function readSignInLink(value: unknown): SignInLink | null {
    if (typeof value !== "string" || value.length > 2048) return null;
    try {
        const link = new URL(value);
        if (link.protocol !== "polaris:" || link.hostname !== "signin") return null;
        const code = link.searchParams.get("code") ?? "";
        const state = link.searchParams.get("state") ?? "";
        return CODE.test(code) && STATE.test(state) ? { code, state } : null;
    } catch {
        return null;
    }
}

/** The sign-in link among a process's arguments (Windows and Linux). */
export function signInLinkIn(argv: readonly string[]): SignInLink | null {
    for (const argument of argv) {
        const link = readSignInLink(argument);
        if (link) return link;
    }
    return null;
}

/** Whether a link answers the sign-in this app is waiting for. */
export function answers(flow: BrowserSignIn | null, link: SignInLink, now: number = Date.now()): boolean {
    if (!flow || now - flow.startedAt > BROWSER_SIGN_IN_TTL_MS) return false;
    const given = Buffer.from(link.state);
    const expected = Buffer.from(flow.state);
    return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The app window's load that trades the code for its own session. */
export function exchangeLoad(flow: BrowserSignIn, link: SignInLink): { url: string; body: string; } {
    return {
        url: new URL("/api/desktop/sign-in", flow.server).toString(),
        body: new URLSearchParams({ code: link.code, verifier: flow.verifier }).toString()
    };
}
