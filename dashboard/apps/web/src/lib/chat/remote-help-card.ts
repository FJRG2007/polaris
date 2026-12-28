/**
 * A remote support code sent to somebody: an ordinary message whose body is a
 * Markdown link, so it is unread, alerts and previews as any message does.
 *
 * The target carries the session's handle and, in an end-to-end encrypted chat
 * only, the nine digits after `#`. A plain message is stored by the server, so
 * it never carries them: the secret half of a code never reaches the server.
 *
 * Pure, so both sides and the tests read one rule.
 */

import { z } from "zod";
import { escapeLabel } from "./game-server-card";
import { parseSupportCode } from "@polaris/core/support-protocol";

/** `<session id>.<tag only this server can make>`, as an invite link carries it. */
export const remoteHelpHandleSchema = z.string().regex(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);

const BODY = /^\[(?:[^\\\]]|\\.)+\]\(polaris-remote-help:([^()\s#]+)(?:#(\d+))?\)$/;

export interface RemoteHelpRef {
    readonly handle: string;
    /** The nine digits, or null when the message was not sealed. */
    readonly digits: string | null;
}

export function remoteHelpMark(
    handle: string,
    label: string,
    digits: string | null = null
): string {
    const parsed = remoteHelpHandleSchema.parse(handle);
    if (digits !== null && !parseSupportCode(digits)) throw new RangeError("Not a support code");
    const hash = digits === null ? "" : `#${digits}`;
    return `[${escapeLabel(label) || "Polaris"}](polaris-remote-help:${parsed}${hash})`;
}

export function remoteHelpIn(body: string): RemoteHelpRef | null {
    const match = BODY.exec(body.trim());
    const handle = remoteHelpHandleSchema.safeParse(match?.[1]);
    if (!match || !handle.success) return null;
    const digits = match[2] ?? null;
    if (digits !== null && !parseSupportCode(digits)) return null;
    return { handle: handle.data, digits };
}

export type RemoteHelpState = "waiting" | "connected" | "used" | "expired";

export interface RemoteHelpSession {
    readonly endedAt: Date | null;
    readonly helperId: string | null;
    readonly hostUserId: string | null;
    readonly code: {
        readonly expiresAt: Date;
        readonly consumedAt: Date | null;
        readonly revokedAt: Date | null;
    } | null;
}

export function remoteHelpState(session: RemoteHelpSession, now: Date): RemoteHelpState {
    const joined = session.helperId !== null && session.hostUserId !== null;
    const code = session.code;
    if (session.endedAt) return joined || code?.consumedAt ? "used" : "expired";
    if (joined || code?.consumedAt) return "connected";
    return code && !code.revokedAt && code.expiresAt > now ? "waiting" : "expired";
}

/**
 * Where the card's button goes, on the address the reader is already on. A
 * helper's code opens the page that hands it to the desktop app; a code shown by
 * the computer needing help opens the helper's screen, which connects at once.
 * `helpPage` is that screen as its app names it; null while none is installed.
 */
export function remoteHelpPath(
    view: { readonly issuer: "host" | "viewer"; readonly helpPage: string | null },
    ref: RemoteHelpRef
): string | null {
    const hash = ref.digits ? `#${ref.digits}` : "";
    if (view.issuer === "viewer") return `/h?i=${encodeURIComponent(ref.handle)}${hash}`;
    return view.helpPage ? `${view.helpPage}${hash}` : null;
}

export interface RemoteHelpCardView {
    readonly state: RemoteHelpState;
    /** Which end made the code. */
    readonly issuer: "host" | "viewer";
    readonly name: string;
    /** The reader made the code. */
    readonly mine: boolean;
    readonly helpPage: string | null;
}
