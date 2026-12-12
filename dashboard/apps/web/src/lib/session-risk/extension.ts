/**
 * The Polaris extension vouching for the browser it runs in: a positive signal,
 * never a requirement, and never a probe for any other extension.
 *
 * The extension asks with its own connection token (`/api/extension/session/attest`)
 * and gets a short-lived statement, `<connection>.<expiry>.<mac>`, HMAC-SHA-512
 * over the account and the connection. Its page script hands that to the page,
 * which sends it with its proof call; the server accepts it only for the same
 * account, while the connection is still live. A page cannot make one up, and a
 * copied one is dead within minutes.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { riskMac, sameText } from "./keys";

export const ATTESTATION_TTL_MS = 5 * 60_000;

const PATTERN = /^([0-9a-f-]{36})\.(\d{13})\.([A-Za-z0-9_-]{86})$/;

function mac(userId: string, connectionId: string, expiresAt: number): string {
    return riskMac("extension", `${userId}\u0000${connectionId}\u0000${expiresAt}`);
}

export function issueAttestation(userId: string, connectionId: string, now = Date.now()): string {
    const expiresAt = now + ATTESTATION_TTL_MS;
    return `${connectionId}.${expiresAt}.${mac(userId, connectionId, expiresAt)}`;
}

/** Whether a statement is this account's live extension's, issued here. */
export async function attestationValid(
    userId: string,
    token: string | null | undefined,
    now = Date.now()
): Promise<boolean> {
    const match = token ? PATTERN.exec(token) : null;
    if (!match) return false;
    const [, connectionId, expiry, given] = match as unknown as [string, string, string, string];
    const expiresAt = Number(expiry);
    if (expiresAt < now || expiresAt > now + ATTESTATION_TTL_MS) return false;
    if (!sameText(mac(userId, connectionId, expiresAt), given)) return false;
    const connection = await prisma.extensionSession
        .findUnique({ where: { id: connectionId }, select: { userId: true, revokedAt: true } })
        .catch(() => null);
    return connection !== null && connection.userId === userId && connection.revokedAt === null;
}
