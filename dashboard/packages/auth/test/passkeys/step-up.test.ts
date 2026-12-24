/**
 * A passkey assertion as a fresh second step. The signature check itself is the
 * WebAuthn library's; what is pinned here is everything around it that makes an
 * assertion count once, for one act, on one session: the challenge is bound to
 * the session and the purpose, spent before it is checked, short-lived, offered
 * only to the credentials it was issued for - and a disabled passkey is refused
 * unless the challenge was issued to turn that very passkey back on.
 */

import type { PasskeyAssertion } from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface VerificationRow {
    id: string;
    identifier: string;
    value: string;
    expiresAt: Date;
    createdAt: Date;
}

interface PasskeyRow {
    id: string;
    userId: string;
    credentialID: string;
    publicKey: string;
    counter: number;
    transports: string | null;
    rpId: string | null;
    disabledAt: Date | null;
    createdAt: Date;
}

let verifications: VerificationRow[] = [];
let passkeys: PasskeyRow[] = [];
let nextId = 1;

const verify = vi.fn(async (_options: { expectedChallenge: string; expectedRPID: string }) => ({
    verified: true,
    authenticationInfo: { newCounter: 7 }
}));

vi.mock("@simplewebauthn/server", () => ({
    verifyAuthenticationResponse: (options: { expectedChallenge: string; expectedRPID: string }) =>
        verify(options)
}));

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_APP_URL: "https://polaris.example" })
}));

function matches(row: PasskeyRow, where: Record<string, unknown>): boolean {
    return Object.entries(where).every(
        ([key, value]) => (row as unknown as Record<string, unknown>)[key] === value
    );
}

vi.mock("@polaris/db", () => ({
    prisma: {
        verification: {
            create: vi.fn(async ({ data }: { data: Omit<VerificationRow, "id" | "createdAt"> }) => {
                const row = { id: `v${nextId++}`, createdAt: new Date(), ...data };
                verifications.push(row);
                return row;
            }),
            findFirst: vi.fn(async ({ where }: { where: { identifier: string } }) => {
                const found = verifications.filter((row) => row.identifier === where.identifier);
                return found[found.length - 1] ?? null;
            }),
            deleteMany: vi.fn(async ({ where }: { where: { identifier: string; id?: string } }) => {
                const before = verifications.length;
                verifications = verifications.filter(
                    (row) =>
                        !(
                            row.identifier === where.identifier &&
                            (where.id === undefined || row.id === where.id)
                        )
                );
                return { count: before - verifications.length };
            })
        },
        passkey: {
            findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
                passkeys.filter((row) => matches(row, where))
            ),
            findFirst: vi.fn(
                async ({ where }: { where: Record<string, unknown> }) =>
                    passkeys.find((row) => matches(row, where)) ?? null
            ),
            update: vi.fn(
                async ({ where, data }: { where: { id: string }; data: { counter: number } }) => {
                    const row = passkeys.find((entry) => entry.id === where.id);
                    if (row) row.counter = data.counter;
                    return row;
                }
            )
        }
    }
}));

const { issuePasskeyStepUp, verifyPasskeyStepUp, passkeysUsableHere } =
    await import("../../src/passkey-step-up.js");

const ceremony = { rpID: "polaris.example", origins: ["https://polaris.example"] };
const scope = { userId: "u1", sessionId: "s1", purpose: "device-security" };

function key(id: string, overrides: Partial<PasskeyRow> = {}): PasskeyRow {
    return {
        id,
        userId: "u1",
        credentialID: `cred-${id}`,
        publicKey: Buffer.from("public-key").toString("base64"),
        counter: 0,
        transports: "internal",
        rpId: "polaris.example",
        disabledAt: null,
        createdAt: new Date(),
        ...overrides
    };
}

function assertion(credentialId: string): PasskeyAssertion {
    return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: { clientDataJSON: "e30", authenticatorData: "AA", signature: "AA" }
    };
}

beforeEach(() => {
    verifications = [];
    passkeys = [key("a"), key("b")];
    nextId = 1;
    verify.mockClear();
});

describe("issuing a passkey step-up", () => {
    it("offers only enabled passkeys bound to this address, with a 256-bit challenge", async () => {
        passkeys.push(
            key("off", { disabledAt: new Date() }),
            key("lan", { rpId: "polaris.local" })
        );
        const options = await issuePasskeyStepUp(scope, ceremony);
        expect(options?.allowCredentials.map((entry) => entry.id)).toEqual(["cred-a", "cred-b"]);
        expect(Buffer.from(options!.challenge, "base64url")).toHaveLength(32);
        expect(await passkeysUsableHere("u1", "polaris.example")).toBe(2);
    });

    it("issues nothing where no enabled passkey works", async () => {
        passkeys = [key("off", { disabledAt: new Date() })];
        expect(await issuePasskeyStepUp(scope, ceremony)).toBeNull();
    });
});

describe("checking a passkey step-up", () => {
    it("accepts an assertion for this session's challenge and records the counter", async () => {
        const options = await issuePasskeyStepUp(scope, ceremony);
        const outcome = await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"));
        expect(outcome).toEqual({ ok: true, passkeyId: "a" });
        expect(verify.mock.calls[0]![0]).toMatchObject({
            expectedChallenge: options!.challenge,
            expectedRPID: "polaris.example"
        });
        expect(passkeys[0]!.counter).toBe(7);
    });

    it("refuses a replayed assertion: the challenge is spent by the first check", async () => {
        await issuePasskeyStepUp(scope, ceremony);
        expect((await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).ok).toBe(true);
        expect(await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).toEqual({
            ok: false,
            reason: "no-challenge"
        });
    });

    it("refuses an assertion made for another purpose", async () => {
        await issuePasskeyStepUp({ ...scope, purpose: "account-profile" }, ceremony);
        expect(await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).toEqual({
            ok: false,
            reason: "no-challenge"
        });
        expect(verify).not.toHaveBeenCalled();
    });

    it("refuses an assertion against another session's challenge", async () => {
        await issuePasskeyStepUp({ ...scope, sessionId: "s2" }, ceremony);
        expect((await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).ok).toBe(false);
    });

    it("refuses a challenge past its two minutes", async () => {
        await issuePasskeyStepUp(scope, ceremony);
        verifications[0]!.expiresAt = new Date(Date.now() - 1);
        expect(await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).toEqual({
            ok: false,
            reason: "expired"
        });
    });

    it("refuses a disabled passkey", async () => {
        await issuePasskeyStepUp(scope, ceremony);
        passkeys[0]!.disabledAt = new Date();
        expect(await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).toEqual({
            ok: false,
            reason: "disabled"
        });
        expect(verify).not.toHaveBeenCalled();
    });

    it("lets a disabled passkey prove itself only on a challenge issued for it", async () => {
        passkeys[0]!.disabledAt = new Date();
        const toggle = { ...scope, purpose: "passkey-toggle:a" };
        const options = await issuePasskeyStepUp(toggle, ceremony, { passkeyId: "a" });
        expect(options?.allowCredentials.map((entry) => entry.id)).toEqual(["cred-a"]);
        // Another passkey cannot answer the challenge issued for this one.
        expect(await verifyPasskeyStepUp(toggle, ceremony, assertion("cred-b"))).toEqual({
            ok: false,
            reason: "unknown"
        });
        await issuePasskeyStepUp(toggle, ceremony, { passkeyId: "a" });
        expect(await verifyPasskeyStepUp(toggle, ceremony, assertion("cred-a"))).toEqual({
            ok: true,
            passkeyId: "a"
        });
    });

    it("refuses a credential of another account", async () => {
        passkeys.push(key("x", { userId: "u2", credentialID: "cred-x" }));
        await issuePasskeyStepUp(scope, ceremony);
        expect((await verifyPasskeyStepUp(scope, ceremony, assertion("cred-x"))).ok).toBe(false);
    });

    it("refuses when the signature does not verify", async () => {
        verify.mockRejectedValueOnce(new Error("Unexpected authentication response challenge"));
        await issuePasskeyStepUp(scope, ceremony);
        expect(await verifyPasskeyStepUp(scope, ceremony, assertion("cred-a"))).toEqual({
            ok: false,
            reason: "failed"
        });
    });

    it("refuses an assertion checked on another address than the challenge", async () => {
        await issuePasskeyStepUp(scope, ceremony);
        expect(
            await verifyPasskeyStepUp(
                scope,
                { rpID: "polaris.local", origins: [] },
                assertion("cred-a")
            )
        ).toEqual({ ok: false, reason: "elsewhere" });
    });
});
