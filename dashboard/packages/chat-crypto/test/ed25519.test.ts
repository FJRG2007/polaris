import { afterEach, describe, expect, it, vi } from "vitest";

const hex = (text: string) =>
    Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));

/** RFC 8032, section 7.1, tests 1 to 3. */
const VECTORS = [
    {
        seed: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        publicKey: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        message: "",
        signature:
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
    },
    {
        seed: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
        publicKey: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
        message: "72",
        signature:
            "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00"
    },
    {
        seed: "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
        publicKey: "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
        message: "af82",
        signature:
            "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a"
    }
];

/** The module as a page loads it: with the platform's Ed25519, or as a WebView without it. */
async function load(platform: boolean): Promise<typeof import("../src/ed25519")> {
    vi.restoreAllMocks();
    vi.resetModules();
    if (!platform) {
        const importKey = crypto.subtle.importKey.bind(crypto.subtle) as (
            ...args: unknown[]
        ) => Promise<CryptoKey>;
        vi.spyOn(crypto.subtle, "importKey").mockImplementation(((...args: unknown[]) =>
            args[2] === "Ed25519"
                ? Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError"))
                : importKey(...args)) as typeof crypto.subtle.importKey);
    }
    return import("../src/ed25519");
}

afterEach(() => vi.restoreAllMocks());

describe.each([
    ["the platform's Ed25519", true],
    ["no platform Ed25519", false]
])("with %s", (_name, platform) => {
    it("makes and accepts the RFC 8032 signatures", async () => {
        const ed = await load(platform);
        for (const vector of VECTORS) {
            const pair = await ed.ed25519KeyPairFromSeed(hex(vector.seed));
            expect(pair.publicKey).toEqual(hex(vector.publicKey));
            expect(await ed.signEd25519(pair.privateKey, hex(vector.message))).toEqual(
                hex(vector.signature)
            );
            expect(
                await ed.verifyEd25519(
                    hex(vector.publicKey),
                    hex(vector.signature),
                    hex(vector.message)
                )
            ).toBe(true);
        }
    });

    it("keeps the private key out of reach", async () => {
        const ed = await load(platform);
        const { privateKey } = await ed.generateEd25519KeyPair();
        expect(privateKey instanceof CryptoKey).toBe(platform);
        if (privateKey instanceof CryptoKey) expect(privateKey.extractable).toBe(false);
        else expect([JSON.stringify(privateKey), Object.keys(privateKey)]).toEqual(["{}", []]);
    });

    it("refuses a changed message or signature, another key and malformed input", async () => {
        const ed = await load(platform);
        const { publicKey, message, signature } = VECTORS[1]!;
        const bad = hex(signature);
        bad[40]! ^= 1;
        expect(await ed.verifyEd25519(hex(publicKey), hex(signature), hex("73"))).toBe(false);
        expect(await ed.verifyEd25519(hex(publicKey), bad, hex(message))).toBe(false);
        expect(
            await ed.verifyEd25519(hex(VECTORS[0]!.publicKey), hex(signature), hex(message))
        ).toBe(false);
        expect(
            await ed.verifyEd25519(hex(publicKey).subarray(1), hex(signature), hex(message))
        ).toBe(false);
        expect(
            await ed.verifyEd25519(hex(publicKey), hex(signature).subarray(1), hex(message))
        ).toBe(false);
    });
});

it("the fallback refuses the identity point, which satisfies the bare equation for any message", async () => {
    const ed = await load(false);
    const identity = hex(`01${"00".repeat(31)}`);
    const forged = new Uint8Array(64);
    forged.set(identity);
    expect(await ed.verifyEd25519(identity, forged, hex("72"))).toBe(false);
});

it("each path verifies what the other signed", async () => {
    const message = new TextEncoder().encode("sealed on one device, opened on another");
    for (const signerHasIt of [true, false]) {
        const signer = await load(signerHasIt);
        const pair = await signer.generateEd25519KeyPair();
        const signature = await signer.signEd25519(pair.privateKey, message);
        const verifier = await load(!signerHasIt);
        expect(await verifier.verifyEd25519(pair.publicKey, signature, message)).toBe(true);
    }
});
