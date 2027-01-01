/**
 * A software WebAuthn authenticator: one ES256 credential that answers a
 * registration or an assertion as a browser would report it. Test data only.
 */

import { isoCBOR } from "@simplewebauthn/server/helpers";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";

const FLAG_PRESENT = 0x01;
const FLAG_VERIFIED = 0x04;
const FLAG_ATTESTED = 0x40;

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

function counterBytes(counter: number): Buffer {
    const out = Buffer.alloc(4);
    out.writeUInt32BE(counter);
    return out;
}

export interface Ceremony {
    readonly challenge: string;
    readonly origin: string;
    readonly rpID: string;
}

export interface Authenticator {
    readonly id: string;
    readonly publicKey: string;
    register(ceremony: Ceremony): Record<string, unknown>;
    assert(ceremony: Ceremony & { readonly counter?: number }): Record<string, unknown>;
}

export function authenticator(name = "fixture-credential-1"): Authenticator {
    const { publicKey, privateKey }: { publicKey: KeyObject; privateKey: KeyObject } =
        generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const credentialId = Buffer.from(name);
    const id = credentialId.toString("base64url");
    const cose = Buffer.from(
        isoCBOR.encode(
            new Map<number, unknown>([
                [1, 2],
                [3, -7],
                [-1, 1],
                [-2, new Uint8Array(Buffer.from(jwk.x!, "base64url"))],
                [-3, new Uint8Array(Buffer.from(jwk.y!, "base64url"))]
            ]) as never
        )
    );
    const clientData = (type: string, ceremony: Ceremony) =>
        Buffer.from(
            JSON.stringify({ type, challenge: ceremony.challenge, origin: ceremony.origin })
        );
    const header = (rpID: string, flags: number, counter: number) =>
        Buffer.concat([sha256(rpID), Buffer.from([flags]), counterBytes(counter)]);
    const wrap = (response: Record<string, unknown>) => ({
        id,
        rawId: id,
        type: "public-key",
        clientExtensionResults: {},
        response
    });
    return {
        id,
        publicKey: cose.toString("base64"),
        register(ceremony) {
            const length = Buffer.alloc(2);
            length.writeUInt16BE(credentialId.length);
            const authData = Buffer.concat([
                header(ceremony.rpID, FLAG_PRESENT | FLAG_VERIFIED | FLAG_ATTESTED, 0),
                Buffer.alloc(16),
                length,
                credentialId,
                cose
            ]);
            const attestation = isoCBOR.encode(
                new Map<string, unknown>([
                    ["fmt", "none"],
                    ["attStmt", new Map()],
                    ["authData", new Uint8Array(authData)]
                ]) as never
            );
            return wrap({
                clientDataJSON: clientData("webauthn.create", ceremony).toString("base64url"),
                attestationObject: Buffer.from(attestation).toString("base64url"),
                transports: ["internal", "hybrid"]
            });
        },
        assert(ceremony) {
            const data = clientData("webauthn.get", ceremony);
            const authData = header(
                ceremony.rpID,
                FLAG_PRESENT | FLAG_VERIFIED,
                ceremony.counter ?? 1
            );
            const signature = sign(
                "sha256",
                Buffer.concat([authData, sha256(data)]),
                privateKey
            );
            return wrap({
                clientDataJSON: data.toString("base64url"),
                authenticatorData: authData.toString("base64url"),
                signature: signature.toString("base64url")
            });
        }
    };
}
