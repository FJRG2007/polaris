/**
 * What the Remote desktops app needs from the dashboard: a computer's password
 * sealed with the master key and opened again, and the short ticket the
 * desktop gateway (`desktop-gateway.mjs`, in the WebSocket sidecar) admits one
 * session with.
 *
 * The ticket is the gateway's only source of where to connect: the computer's
 * address and port, the person and the session, signed with a key derived from
 * the instance's auth secret (which the sidecar already holds), valid for one
 * minute and spent on first use. The browser carries it, never chooses what is
 * in it.
 *
 * Server-only.
 */

import { createHmac } from "node:crypto";
import { loadEnv } from "@polaris/config";
import type { SealedSecret } from "@/lib/calendar-host";
import { decryptSecret, encryptSecret } from "@polaris/storage";

/** How long a ticket admits its session for. */
export const DESKTOP_TICKET_MS = 60_000;

/** Where the browser opens each kind of session, on the dashboard's own origin. */
export const DESKTOP_GATEWAY_PATHS = {
    rdp: "/api/deploy/ws/desktop/rdp",
    vnc: "/api/deploy/ws/desktop/vnc"
} as const;

export interface DesktopTicketClaims {
    /** The session row the gateway reports back to. */
    readonly sid: string;
    readonly uid: string;
    /** The computer. */
    readonly cid: string;
    readonly proto: "rdp" | "vnc";
    readonly host: string;
    readonly port: number;
}

/** Same derivation as `ticketKey` in desktop-gateway.mjs; a test holds the two together. */
export function desktopTicketKey(secret: string): Buffer {
    return createHmac("sha256", secret).update("polaris remote-desktop ticket v1").digest();
}

/** A signed ticket for one session, `body.mac`, both base64url. */
export function signDesktopTicket(claims: DesktopTicketClaims, secret: string, now = Date.now()): string {
    const body = Buffer.from(JSON.stringify({ v: 1, ...claims, exp: now + DESKTOP_TICKET_MS }), "utf8").toString("base64url");
    const mac = createHmac("sha256", desktopTicketKey(secret)).update(body).digest("base64url");
    return `${body}.${mac}`;
}

/** The ticket the app hands the browser for a session it has just recorded. */
export async function mintDesktopTicket(claims: DesktopTicketClaims): Promise<{ token: string; path: string; expiresAt: number }> {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    if (!secret) throw new Error("POLARIS_AUTH_SECRET is not set");
    const now = Date.now();
    return { token: signDesktopTicket(claims, secret, now), path: DESKTOP_GATEWAY_PATHS[claims.proto], expiresAt: now + DESKTOP_TICKET_MS };
}

/** Seal a computer's password for storing. */
export async function sealRemoteSecret(secret: string): Promise<SealedSecret> {
    const blob = encryptSecret(secret, loadEnv().POLARIS_MASTER_KEY);
    return { encryptedSecret: blob.ciphertext, secretNonce: blob.nonce, secretKeyId: blob.keyId };
}

/** The stored password, or null when there is none or the key it was sealed under is gone. */
export async function openRemoteSecret(sealed: {
    readonly encryptedSecret: Uint8Array | null;
    readonly secretNonce: Uint8Array | null;
    readonly secretKeyId: string | null;
}): Promise<string | null> {
    if (!sealed.encryptedSecret || !sealed.secretNonce) return null;
    try {
        return decryptSecret(
            { ciphertext: Buffer.from(sealed.encryptedSecret), nonce: Buffer.from(sealed.secretNonce), keyId: sealed.secretKeyId ?? "" },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch {
        return null;
    }
}
