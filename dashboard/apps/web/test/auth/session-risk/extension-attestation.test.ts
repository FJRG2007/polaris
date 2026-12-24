/**
 * The Polaris extension vouching for the browser it runs in
 * (lib/session-risk/extension): a statement only the server could have
 * issued, for the live connection it names, and only while that connection
 * is still the account's own.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({
        POLARIS_AUTH_SECRET: "test-secret-test-secret-test-secret",
        POLARIS_SECURE_COOKIES: false
    })
}));

interface Connection {
    userId: string;
    revokedAt: Date | null;
}
const connections = new Map<string, Connection>();
vi.mock("@polaris/db", () => ({
    prisma: {
        extensionSession: {
            findUnique: async ({ where }: { where: { id: string } }) =>
                connections.get(where.id) ?? null
        }
    }
}));

const { issueAttestation, attestationValid, ATTESTATION_TTL_MS } =
    await import("../../../src/lib/session-risk/extension");

const CONN_A = "11111111-1111-1111-1111-111111111111";
const CONN_B = "22222222-2222-2222-2222-222222222222";
const CONN_GONE = "33333333-3333-3333-3333-333333333333";

describe("extension attestation", () => {
    it("accepts a statement for the same account while its connection is live", async () => {
        connections.set(CONN_A, { userId: "user-a", revokedAt: null });
        const token = issueAttestation("user-a", CONN_A);
        expect(await attestationValid("user-a", token)).toBe(true);
    });

    it("never vouches for another account, even with its own live connection", async () => {
        connections.set(CONN_A, { userId: "user-a", revokedAt: null });
        const token = issueAttestation("user-a", CONN_A);
        expect(await attestationValid("user-b", token)).toBe(false);
    });

    it("stops vouching the moment the connection it names is revoked", async () => {
        connections.set(CONN_A, { userId: "user-a", revokedAt: null });
        const token = issueAttestation("user-a", CONN_A);
        connections.set(CONN_A, { userId: "user-a", revokedAt: new Date() });
        expect(await attestationValid("user-a", token)).toBe(false);
    });

    it("refuses a statement for a connection that no longer exists", async () => {
        const token = issueAttestation("user-a", CONN_GONE);
        expect(await attestationValid("user-a", token)).toBe(false);
    });

    it("expires on its own, with no revocation needed", async () => {
        connections.set(CONN_A, { userId: "user-a", revokedAt: null });
        const now = Date.now();
        const token = issueAttestation("user-a", CONN_A, now);
        expect(await attestationValid("user-a", token, now + ATTESTATION_TTL_MS - 1)).toBe(true);
        expect(await attestationValid("user-a", token, now + ATTESTATION_TTL_MS + 1)).toBe(false);
    });

    it("refuses a token for one connection spliced onto another's signature", async () => {
        connections.set(CONN_A, { userId: "user-a", revokedAt: null });
        connections.set(CONN_B, { userId: "user-a", revokedAt: null });
        const token = issueAttestation("user-a", CONN_A);
        const [, expiry, mac] = token.split(".");
        const forged = `${CONN_B}.${expiry}.${mac}`;
        expect(await attestationValid("user-a", forged)).toBe(false);
    });

    it("refuses malformed, empty and missing tokens", async () => {
        expect(await attestationValid("user-a", "not-a-token")).toBe(false);
        expect(await attestationValid("user-a", "")).toBe(false);
        expect(await attestationValid("user-a", null)).toBe(false);
        expect(await attestationValid("user-a", undefined)).toBe(false);
    });
});
