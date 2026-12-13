/**
 * A disabled passkey, end to end through the real WebAuthn check: a signed
 * assertion from a real P-256 key is refused at sign-in and at step-up while
 * the passkey is disabled, and accepted once it is on again. The step-up side
 * also proves the stored public key is read the way better-auth wrote it, and
 * that a signature over another challenge (a replay from elsewhere) fails.
 */

import type { PasskeyAssertion } from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

interface VerificationRow {
    id: string;
    identifier: string;
    value: string;
    expiresAt: Date;
    createdAt: Date;
}

let verifications: VerificationRow[] = [];
let disabledAt: Date | null = null;
let counter = 0;
/** The authenticator's own count, ahead of what is stored after each use. */
let signCount = 0;

const RP = "polaris.example";
const ORIGIN = `https://${RP}`;
const CREDENTIAL = Buffer.from("credential-one-for-tests").toString("base64url");
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });

/** The COSE form of the public key, base64 as better-auth stores it. */
function storedPublicKey(publicKey: KeyObject): string {
    const jwk = publicKey.export({ format: "jwk" });
    const x = Buffer.from(jwk.x!, "base64url");
    const y = Buffer.from(jwk.y!, "base64url");
    const cose = Buffer.concat([
        Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
        x,
        Buffer.from([0x22, 0x58, 0x20]),
        y
    ]);
    return cose.toString("base64");
}

function row() {
    return {
        id: "pk1",
        userId: "u1",
        credentialID: CREDENTIAL,
        publicKey: storedPublicKey(keys.publicKey),
        counter,
        transports: "internal",
        rpId: RP,
        disabledAt
    };
}

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_APP_URL: ORIGIN }) }));

vi.mock("@polaris/db", () => ({
    prisma: {
        verification: {
            create: vi.fn(async ({ data }: { data: Omit<VerificationRow, "id" | "createdAt"> }) => {
                const created = {
                    id: `v${verifications.length + 1}`,
                    createdAt: new Date(),
                    ...data
                };
                verifications.push(created);
                return created;
            }),
            findFirst: vi.fn(
                async ({ where }: { where: { identifier: string } }) =>
                    verifications.filter((entry) => entry.identifier === where.identifier).at(-1) ??
                    null
            ),
            deleteMany: vi.fn(async ({ where }: { where: { identifier: string; id?: string } }) => {
                const before = verifications.length;
                verifications = verifications.filter(
                    (entry) =>
                        !(
                            entry.identifier === where.identifier &&
                            (!where.id || entry.id === where.id)
                        )
                );
                return { count: before - verifications.length };
            })
        },
        passkey: {
            findMany: vi.fn(async ({ where }: { where: { disabledAt?: null; id?: string } }) =>
                where.disabledAt === null && disabledAt ? [] : [row()]
            ),
            findFirst: vi.fn(async ({ where }: { where: { credentialID?: string } }) =>
                !where.credentialID || where.credentialID === CREDENTIAL ? row() : null
            ),
            update: vi.fn(async ({ data }: { data: { counter: number } }) => {
                counter = data.counter;
                return row();
            })
        }
    }
}));

const { issuePasskeyStepUp, verifyPasskeyStepUp } = await import("../../src/passkey-step-up.js");
const { refuseDisabledPasskey } = await import("../../src/auth.js");

/** What an authenticator holding the key returns for `challenge`. */
function signedAssertion(challenge: string): PasskeyAssertion {
    signCount += 1;
    const authenticatorData = Buffer.concat([
        createHash("sha256").update(RP).digest(),
        Buffer.from([0x05]),
        Buffer.from([0, 0, 0, signCount])
    ]);
    const clientDataJSON = Buffer.from(
        JSON.stringify({ type: "webauthn.get", challenge, origin: ORIGIN, crossOrigin: false })
    );
    const signature = sign(
        "sha256",
        Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]),
        keys.privateKey
    );
    return {
        id: CREDENTIAL,
        rawId: CREDENTIAL,
        type: "public-key",
        response: {
            clientDataJSON: clientDataJSON.toString("base64url"),
            authenticatorData: authenticatorData.toString("base64url"),
            signature: signature.toString("base64url")
        }
    };
}

const ceremony = { rpID: RP, origins: [ORIGIN] };
const scope = { userId: "u1", sessionId: "s1", purpose: "device-security" };

beforeEach(() => {
    verifications = [];
    disabledAt = null;
    counter = 0;
    signCount = 0;
});

describe("a disabled passkey at sign-in", () => {
    it("is refused with a code the sign-in screen reads", async () => {
        disabledAt = new Date();
        await expect(refuseDisabledPasskey(CREDENTIAL)).rejects.toMatchObject({
            body: { code: "PASSKEY_DISABLED" }
        });
    });

    it("signs in again once it is enabled", async () => {
        await expect(refuseDisabledPasskey(CREDENTIAL)).resolves.toBeUndefined();
    });
});

describe("a passkey step-up through the real signature check", () => {
    it("accepts a genuine assertion for this challenge", async () => {
        const options = await issuePasskeyStepUp(scope, ceremony);
        const outcome = await verifyPasskeyStepUp(
            scope,
            ceremony,
            signedAssertion(options!.challenge)
        );
        expect(outcome).toEqual({ ok: true, passkeyId: "pk1" });
        expect(counter).toBe(1);
    });

    it("refuses a genuine assertion over another challenge", async () => {
        await issuePasskeyStepUp(scope, ceremony);
        const elsewhere = Buffer.alloc(32, 7).toString("base64url");
        expect(await verifyPasskeyStepUp(scope, ceremony, signedAssertion(elsewhere))).toEqual({
            ok: false,
            reason: "failed"
        });
    });

    it("refuses a genuine assertion from a disabled passkey", async () => {
        const options = await issuePasskeyStepUp(scope, ceremony);
        disabledAt = new Date();
        expect(
            await verifyPasskeyStepUp(scope, ceremony, signedAssertion(options!.challenge))
        ).toEqual({
            ok: false,
            reason: "disabled"
        });
    });

    it("lets the disabled passkey prove itself to be turned back on", async () => {
        disabledAt = new Date();
        const toggle = { ...scope, purpose: "passkey-toggle:pk1" };
        expect(await issuePasskeyStepUp(scope, ceremony)).toBeNull();
        const options = await issuePasskeyStepUp(toggle, ceremony, { passkeyId: "pk1" });
        expect(
            await verifyPasskeyStepUp(toggle, ceremony, signedAssertion(options!.challenge))
        ).toEqual({
            ok: true,
            passkeyId: "pk1"
        });
    });
});
