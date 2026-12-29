/**
 * Get help: what the main process and the three support pages say to each other,
 * and how a helper's code or link is read (docs/remote-support-plan.md, P2).
 * Free of Electron, for the tests.
 */

import { parseSupportCode, type SupportCode, type SupportEndReason } from "@polaris/core/support-protocol";

/**
 * - `idle`: nothing running; the window offers a code or a box to type one.
 * - `starting`: asking the server.
 * - `waiting`: connected, nobody has proven the code yet.
 * - `asking`: somebody with the code is here; the person decides.
 * - `sharing` / `paused`: allowed.
 * - `ended`: over, with why.
 */
export type HelpPhase = "idle" | "starting" | "waiting" | "asking" | "sharing" | "paused" | "ended";

/** The phases in which a session holds anything: a socket, a window, a timer. */
export function helpActive(phase: HelpPhase): boolean {
    return phase !== "idle" && phase !== "ended";
}

export interface HelpView {
    readonly phase: HelpPhase;
    /** The nine digits to read aloud, while this computer shows the code. */
    readonly code: string | null;
    /** The Polaris the session goes through, as a host name. */
    readonly instance: string | null;
    readonly helper: { readonly name: string; readonly picture: string | null; } | null;
    /** Whether this computer can be controlled at all (Windows), and whether the helper is allowed to now. */
    readonly controllable: boolean;
    readonly control: boolean;
    /** A sentence for the person: why it ended, or why it could not start. */
    readonly message: string | null;
    /** macOS only: the system has not let Polaris record the screen yet. */
    readonly screenBlocked: boolean;
    /** A code or link a deep link brought, waiting for the person to press Connect. */
    readonly prefill: string | null;
}

/** What the streaming page needs to join: main hands it over once, and keeps no other copy of the secret. */
export interface StreamConfig {
    readonly url: string;
    readonly token: string;
    readonly secret: string;
    readonly rendezvous: string;
    readonly session: string;
    /** The instance's origin the handshake is bound to. */
    readonly origin: string;
    readonly name: string;
    readonly os: string;
    readonly version: string;
}

export interface SupportDisplay {
    readonly id: string;
    readonly name: string;
    readonly width: number;
    readonly height: number;
    readonly primary: boolean;
}

export type StreamCommand =
    | { readonly type: "start"; readonly config: StreamConfig; }
    | { readonly type: "consent"; readonly decision: "allow" | "deny"; readonly mode?: "view" | "control"; }
    | { readonly type: "displays"; readonly displays: readonly SupportDisplay[]; }
    | { readonly type: "pause"; readonly paused: boolean; }
    | { readonly type: "stop"; readonly reason: SupportEndReason; };

export type StreamEvent =
    /** Somebody proved they hold the code; nothing has been captured. */
    | { readonly type: "authenticated"; }
    | { readonly type: "peer-left"; }
    | { readonly type: "display"; readonly id: string; }
    | { readonly type: "closed"; readonly reason: SupportEndReason | "lost"; }
    | { readonly type: "capture-failed"; }
    /** The helper's input, only sent once control was allowed; checked again by the main process. */
    | { readonly type: "input"; readonly events: unknown; };

export type HelpInput = {
    readonly kind: "code";
    readonly code: SupportCode;
    /** The Polaris a link names, or null for bare digits. */
    readonly origin: string | null;
    /** The link's `?i=`: shows this Polaris that its helper sent it. */
    readonly invite: string | null;
};

const INVITE = /[?&]i=([0-9a-f-]{36}\.[A-Za-z0-9_-]{43})(?:[&#]|$)/;

/** `polaris://help/<instance>/<code>` (with any `?i=`), `https://<instance>/h#<code>` (with any `?i=`) or `/h/<code>`. */
const LINK = /^(?:polaris:\/\/help\/([^/\s]+)\/|(https?:\/\/[^/\s?#]+)\/h(?:\/|(?:\?[^#\s]*)?#))([\d-]{9,11})\/?(?:\?[^#\s]*)?$/i;

/**
 * What a person typed or pasted: nine digits, or an invite link naming any
 * Polaris. A link for the Polaris in use keeps that address (and its scheme); any
 * other one must be reached over https.
 */
export function readHelpInput(typed: string, origin: string | null, same: readonly string[] = []): HelpInput | null {
    const text = typed.trim();
    if (text.length > 512) return null;
    const link = LINK.exec(text);
    if (link) {
        let named: URL;
        try {
            named = new URL(link[2] ?? `https://${link[1]}`);
        } catch {
            return null;
        }
        const code = parseSupportCode(link[3]!);
        if (!code) return null;
        const invite = INVITE.exec(text)?.[1] ?? null;
        // A link on another address of the same Polaris is taken on the one in use,
        // which is known to work here: the public one may not answer on this network.
        if (origin && (new URL(origin).host === named.host || same.includes(named.origin))) return { kind: "code", code, origin, invite };
        if (named.protocol !== "https:" || named.username || named.password) return null;
        return { kind: "code", code, origin: named.origin, invite };
    }
    const code = parseSupportCode(text);
    return code ? { kind: "code", code, origin: null, invite: null } : null;
}

/** The `polaris://help...` link among a process's arguments or an opened URL, or null. */
export function helpLinkIn(argv: readonly string[]): string | null {
    return argv.find((argument) => argument.length <= 512 && /^polaris:\/\/help(\/|$)/i.test(argument)) ?? null;
}

/** Why a session ended, as the person at this computer reads it. */
export function endedWords(reason: SupportEndReason | "lost"): string {
    switch (reason) {
        case "stopped":
            return "The session was ended. Nobody can see your screen.";
        case "denied":
            return "You did not allow it. Nothing was shared.";
        case "confirm_failed":
            return "The code was typed wrong too many times. Nothing was shared. Start again for a new code.";
        case "expired":
            return "The code expired. Start again for a new one.";
        case "revoked":
            return "This Polaris ended the session.";
        case "disabled":
            return "Remote support was turned off on this Polaris.";
        case "peer_left":
            return "The other person disconnected. Nobody can see your screen.";
        case "slow":
        case "flood":
            return "The connection could not keep up, so the session ended.";
        case "unauthorized":
            return "This Polaris did not accept the connection. Start again for a new code.";
        case "busy":
            return "This Polaris is helping as many people as it can right now. Try again in a few minutes.";
        default:
            return "The connection was lost. Nobody can see your screen.";
    }
}

/** Unattended access as the Get help window draws it. */
export interface UnattendedView {
    readonly phase: "off" | "pairing" | "on";
    /** The code to approve this computer with, while pairing. */
    readonly code: string | null;
    /** What whoever connects types, grouped for reading. */
    readonly accessKey: string | null;
    readonly owner: string | null;
    readonly instance: string | null;
    readonly message: string | null;
}
