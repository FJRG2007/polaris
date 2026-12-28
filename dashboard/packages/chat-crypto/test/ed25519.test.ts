import { afterEach, describe, expect, it, vi } from "vitest";
import { ed25519KeyPair, signEd25519, verifyEd25519 } from "../src/ed25519";

const seed = new Uint8Array(32).fill(7);
const message = new TextEncoder().encode("a signed tree head");

/** A WebView older than Chrome 137: every Ed25519 call is refused. */
function withoutWebCryptoEd25519(): void {
    const importKey = crypto.subtle.importKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "importKey").mockImplementation(((...args: Parameters<typeof importKey>) => {
        const algorithm = args[2] as string | { name: string };
        if ((typeof algorithm === "string" ? algorithm : algorithm.name) === "Ed25519")
            return Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError"));
        return importKey(...args);
    }) as typeof crypto.subtle.importKey);
}

afterEach(() => vi.restoreAllMocks());

describe("Ed25519 where WebCrypto has none", () => {
    it("signs and verifies the same bytes as WebCrypto", async () => {
        const native = await ed25519KeyPair(seed);
        const nativeSignature = await signEd25519(native.privateKey, message);

        withoutWebCryptoEd25519();
        const software = await ed25519KeyPair(seed);
        expect(software.publicKey).toEqual(native.publicKey);
        expect(software.privateKey.extractable).toBe(false);
        // Ed25519 is deterministic, so both engines answer one signature.
        expect(await signEd25519(software.privateKey, message)).toEqual(nativeSignature);
        expect(await verifyEd25519(software.publicKey, nativeSignature, message)).toBe(true);
    });

    it("refuses a changed message, a wrong key and malformed input", async () => {
        withoutWebCryptoEd25519();
        const { privateKey, publicKey } = await ed25519KeyPair(seed);
        const signature = await signEd25519(privateKey, message);
        const other = await ed25519KeyPair(new Uint8Array(32).fill(8));
        expect(await verifyEd25519(publicKey, signature, message.slice(1))).toBe(false);
        expect(await verifyEd25519(other.publicKey, signature, message)).toBe(false);
        expect(await verifyEd25519(publicKey.slice(1), signature, message)).toBe(false);
        expect(await verifyEd25519(publicKey, signature.slice(1), message)).toBe(false);
    });
});
