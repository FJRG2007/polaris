/**
 * One passkey across the instance's hosts (WebAuthn Related Origin Requests),
 * request by request: which relying party each address's ceremony runs under,
 * what the main host publishes at `/.well-known/webauthn`, and real P-256
 * assertions checked against it - a passkey made under the main host signing in
 * there and on a related host, a passkey made on a host before (bound to that
 * host) still signing in there, and a host that is removed dropping out of the
 * list and out of the ceremony on the next request.
 */

import type { PasskeyAssertion } from "@polaris/core";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

const MAIN = "polaris.example.com";
const RELATED = "example.onpolaris.app";
const OTHER = "polaris.example.net";
const LAN = "polaris.local";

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

interface VerificationRow {
    id: string;
    identifier: string;
    value: string;
    expiresAt: Date;
    createdAt: Date;
}

let passkeys: PasskeyRow[] = [];
let verifications: VerificationRow[] = [];
let live: string[] = [];

vi.mock("@polaris/db", () => ({
    prisma: {
        verification: {
            create: vi.fn(async ({ data }: { data: Omit<VerificationRow, "id" | "createdAt"> }) => {
                const row = { id: `v${verifications.length + 1}`, createdAt: new Date(), ...data };
                verifications.push(row);
                return row;
            }),
            findFirst: vi.fn(
                async ({ where }: { where: { identifier: string } }) =>
                    verifications.filter((row) => row.identifier === where.identifier).at(-1) ??
                    null
            ),
            deleteMany: vi.fn(async ({ where }: { where: { identifier: string; id?: string } }) => {
                const before = verifications.length;
                verifications = verifications.filter(
                    (row) =>
                        !(row.identifier === where.identifier && (!where.id || row.id === where.id))
                );
                return { count: before - verifications.length };
            })
        },
        passkey: {
            findMany: vi.fn(async ({ where }: { where: { userId: string; disabledAt?: null } }) =>
                passkeys.filter(
                    (row) =>
                        row.userId === where.userId &&
                        (where.disabledAt !== null || !row.disabledAt)
                )
            ),
            findFirst: vi.fn(
                async ({ where }: { where: { credentialID: string } }) =>
                    passkeys.find((row) => row.credentialID === where.credentialID) ?? null
            ),
            update: vi.fn(
                async ({ where, data }: { where: { id: string }; data: Partial<PasskeyRow> }) => {
                    const row = passkeys.find((entry) => entry.id === where.id);
                    if (!row) throw new Error("no such passkey");
                    Object.assign(row, data);
                    return row;
                }
            )
        }
    }
}));

type AuthModule = typeof import("../../src/auth.js");
type StepUpModule = typeof import("../../src/passkey-step-up.js");
let authModule: AuthModule;
let stepUp: StepUpModule;

beforeAll(async () => {
    process.env.POLARIS_DATABASE_URL = "postgresql://polaris:polaris@127.0.0.1:5432/polaris";
    process.env.POLARIS_AUTH_SECRET = "test-secret-value-0123456789";
    process.env.POLARIS_MASTER_KEY = Buffer.alloc(32).toString("base64");
    process.env.POLARIS_APP_URL = `https://${MAIN}`;
    process.env.POLARIS_LOCAL_HOSTNAME = "polaris";
    authModule = await import("../../src/auth.js");
    stepUp = await import("../../src/passkey-step-up.js");
});

beforeEach(() => {
    passkeys = [];
    verifications = [];
    live = [RELATED, OTHER];
});

/** The live host list, read on every call the way the app's resolver is. */
function requestAuth() {
    return authModule.createRequestAuth({ configuredHosts: async () => live });
}

/** The headers a browser on `host` sends: the opt-in cookie once it found it
 *  can use related origins, and the header that keeps one ceremony on the host. */
function from(host: string, { relates = false, stayHere = false } = {}): Headers {
    const headers = new Headers({ host });
    if (relates) headers.set("cookie", "theme=dark; polaris-passkey-rp=related");
    if (stayHere) headers.set("x-polaris-passkey-rp", "own");
    return headers;
}

/** An authenticator holding a P-256 key, as the platform keeps it. */
function authenticator(credentialId: string) {
    const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
    let signCount = 0;
    return {
        credentialId,
        publicKey: storedPublicKey(keys.publicKey),
        /** The assertion it makes for `challenge` under `rpId`, on `origin`. */
        assert(challenge: string, rpId: string, origin: string): PasskeyAssertion {
            signCount += 1;
            const authenticatorData = Buffer.concat([
                createHash("sha256").update(rpId).digest(),
                Buffer.from([0x05]),
                Buffer.from([0, 0, 0, signCount])
            ]);
            const clientDataJSON = Buffer.from(
                JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false })
            );
            const signature = sign(
                "sha256",
                Buffer.concat([
                    authenticatorData,
                    createHash("sha256").update(clientDataJSON).digest()
                ]),
                keys.privateKey
            );
            return {
                id: credentialId,
                rawId: credentialId,
                type: "public-key",
                response: {
                    clientDataJSON: clientDataJSON.toString("base64url"),
                    authenticatorData: authenticatorData.toString("base64url"),
                    signature: signature.toString("base64url")
                }
            };
        }
    };
}

/** The COSE form of the public key, base64 as better-auth stores it. */
function storedPublicKey(publicKey: KeyObject): string {
    const jwk = publicKey.export({ format: "jwk" });
    return Buffer.concat([
        Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
        Buffer.from(jwk.x!, "base64url"),
        Buffer.from([0x22, 0x58, 0x20]),
        Buffer.from(jwk.y!, "base64url")
    ]).toString("base64");
}

/** Register a credential the way the catch-all route does: the plugin writes
 *  the row, then the relying party the ceremony ran under is recorded on it. */
async function register(
    key: ReturnType<typeof authenticator>,
    headers: Headers,
    auth = requestAuth()
): Promise<PasskeyRow> {
    const here = await auth.passkeyHere(headers);
    if (!here) throw new Error("no passkey on this address");
    const row: PasskeyRow = {
        id: `pk-${key.credentialId}`,
        userId: "u1",
        credentialID: key.credentialId,
        publicKey: key.publicKey,
        counter: 0,
        transports: "internal",
        rpId: null,
        disabledAt: null,
        createdAt: new Date()
    };
    passkeys.push(row);
    const request = new Request(`https://${here.address}/api/auth/passkey/verify-registration`, {
        method: "POST",
        headers
    });
    await authModule.recordPasskeyOrigin(
        request,
        Response.json({ id: row.id, name: "Laptop" }),
        here.address,
        here.rpID
    );
    return row;
}

/** Sign in with a passkey on `headers`' host through the real signature check:
 *  challenge on one request, assertion on the next, as the browser does. */
async function signIn(
    key: ReturnType<typeof authenticator>,
    headers: Headers,
    purpose = "sign-in"
) {
    const auth = requestAuth();
    const scope = { userId: "u1", sessionId: "s1", purpose };
    const issuing = await auth.passkeyCeremony(headers);
    if (!issuing) return { ok: false as const, reason: "no-ceremony" };
    const options = await stepUp.issuePasskeyStepUp(scope, issuing);
    if (!options) return { ok: false as const, reason: "no-passkey-here" };
    const host = headers.get("host")!;
    const assertion = key.assert(options.challenge, options.rpId, `https://${host}`);
    const checking = await auth.passkeyCeremony(headers);
    if (!checking) return { ok: false as const, reason: "no-ceremony" };
    return {
        ...(await stepUp.verifyPasskeyStepUp(scope, checking, assertion)),
        rpId: options.rpId
    };
}

describe("the related-origins list", () => {
    it("names the instance's other hosts, from the live list", async () => {
        expect(await requestAuth().relatedOrigins()).toMatchObject({
            main: MAIN,
            origins: [`https://${RELATED}`, `https://${OTHER}`]
        });
    });

    it("drops a host the moment it is removed, with no restart", async () => {
        const auth = requestAuth();
        live = [RELATED];
        expect((await auth.relatedOrigins()).origins).toEqual([`https://${RELATED}`]);
    });
});

describe("which relying party a ceremony runs under", () => {
    it("is the main host on the main host, whatever the browser", async () => {
        expect(await requestAuth().passkeyHere(from(MAIN))).toMatchObject({
            rpID: MAIN,
            related: true
        });
    });

    it("is the main host on a related host, for a browser that can read the list", async () => {
        expect(await requestAuth().passkeyHere(from(RELATED, { relates: true }))).toMatchObject({
            address: RELATED,
            own: RELATED,
            main: MAIN,
            related: true,
            rpID: MAIN
        });
    });

    it("stays on the host for a browser that cannot, as it always did", async () => {
        expect(await requestAuth().passkeyHere(from(RELATED))).toMatchObject({
            related: true,
            rpID: RELATED
        });
    });

    it("stays on the host when the ceremony asks to, for a passkey made there", async () => {
        expect(
            await requestAuth().passkeyHere(from(RELATED, { relates: true, stayHere: true }))
        ).toMatchObject({ rpID: RELATED });
    });

    it("is the main host on a name under it, for a browser that cannot read the list", async () => {
        live = [MAIN, `eu.${MAIN}`];
        expect(await requestAuth().passkeyHere(from(`eu.${MAIN}`))).toMatchObject({
            related: true,
            rpID: MAIN
        });
        expect(
            await requestAuth().passkeyHere(from(`eu.${MAIN}`, { stayHere: true }))
        ).toMatchObject({ rpID: `eu.${MAIN}` });
    });

    it("stays on a host the list cannot hold, cookie or not", async () => {
        expect(await requestAuth().passkeyHere(from(LAN, { relates: true }))).toMatchObject({
            related: false,
            rpID: LAN
        });
    });
});

describe("a passkey across hosts", () => {
    it("made on the main host, signs in there and on a related host", async () => {
        const key = authenticator("main-credential-for-tests");
        const row = await register(key, from(MAIN));
        expect(row.rpId).toBe(MAIN);

        expect(await signIn(key, from(MAIN))).toMatchObject({ ok: true, rpId: MAIN });
        expect(await signIn(key, from(RELATED, { relates: true }))).toMatchObject({
            ok: true,
            rpId: MAIN
        });
    });

    it("made on a related host in a browser that can, is made under the main host", async () => {
        const key = authenticator("related-credential-for-tests");
        const row = await register(key, from(RELATED, { relates: true }));
        expect(row.rpId).toBe(MAIN);
        expect(await signIn(key, from(OTHER, { relates: true }))).toMatchObject({ ok: true });
    });

    it("is not offered on a related host to a browser that cannot use it there", async () => {
        const key = authenticator("main-credential-for-tests");
        await register(key, from(MAIN));
        expect(await signIn(key, from(RELATED))).toEqual({ ok: false, reason: "no-passkey-here" });
    });

    it("made on a host before, still signs in on that host", async () => {
        const key = authenticator("legacy-credential-for-tests");
        // Registered before the main host shared its passkeys: bound to the host.
        const row = await register(key, from(RELATED));
        expect(row.rpId).toBe(RELATED);

        expect(await signIn(key, from(RELATED))).toMatchObject({ ok: true, rpId: RELATED });
        // And in a browser that now runs prompts under the main host.
        expect(await signIn(key, from(RELATED, { relates: true }))).toMatchObject({
            ok: true,
            rpId: RELATED
        });
    });

    it("from before the address was recorded, still signs in on the published host", async () => {
        const key = authenticator("unrecorded-credential-for-tests");
        await register(key, from(MAIN));
        passkeys[0].rpId = null;
        expect(await signIn(key, from(MAIN))).toMatchObject({ ok: true, rpId: MAIN });
    });

    it("refuses an assertion made under the main host but sent from an unlisted host", async () => {
        const key = authenticator("main-credential-for-tests");
        await register(key, from(MAIN));
        const auth = requestAuth();
        const scope = { userId: "u1", sessionId: "s1", purpose: "sign-in" };
        const options = await stepUp.issuePasskeyStepUp(
            scope,
            (await auth.passkeyCeremony(from(MAIN)))!
        );
        // Signed for the challenge, but the browser reports a host nobody listed.
        const forged = key.assert(options!.challenge, MAIN, "https://elsewhere.example.org");
        expect(
            await stepUp.verifyPasskeyStepUp(
                scope,
                (await auth.passkeyCeremony(from(MAIN)))!,
                forged
            )
        ).toEqual({ ok: false, reason: "failed" });
    });

    it("stops working on a host once that host is removed", async () => {
        const key = authenticator("main-credential-for-tests");
        await register(key, from(MAIN));
        expect(await signIn(key, from(OTHER, { relates: true }))).toMatchObject({ ok: true });

        live = [RELATED];
        expect(await signIn(key, from(OTHER, { relates: true }))).toEqual({
            ok: false,
            reason: "no-ceremony"
        });
        // The hosts still listed are untouched.
        expect(await signIn(key, from(RELATED, { relates: true }))).toMatchObject({ ok: true });
    });
});
