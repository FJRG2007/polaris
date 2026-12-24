/**
 * The content layer over MLS: a message opens only with its own history key
 * and its own binding (conversation, epoch, message id, sender leaf); every
 * flipped byte, swapped field or wrong key fails with the one coarse error;
 * the derivation is pinned by a known-answer vector so a refactor cannot
 * silently change what stored ciphertexts need to open; and a history-key
 * envelope opens only for the account, conversation and epoch it was sealed to.
 */

import { describe, expect, it } from "vitest";
import * as account from "../src/account-key";
import * as content from "../src/message-content";

const HK = new Uint8Array(32).map((_, index) => index);
const BINDING = { conversationId: "0190a5b2-0000-7000-8000-000000000001", epoch: 7n, messageId: "0190a5b2-0000-7000-8000-0000000000aa", senderLeaf: 3 };
const text = new TextEncoder();
const hex = (value: Uint8Array) => Buffer.from(value).toString("hex");

describe("message content", () => {
    it("round-trips, and every seal of one binding carries its own salt", async () => {
        const sealed = await content.sealMessage(HK, BINDING, text.encode("hello"));
        expect(sealed[0]).toBe(content.MESSAGE_CONTENT_VERSION);
        expect(sealed).toHaveLength(1 + content.SEAL_SALT_BYTES + 5 + 16);
        expect(new TextDecoder().decode(await content.openMessage(HK, BINDING, sealed))).toBe("hello");
        // Two seals of one binding share neither salt nor ciphertext, whatever their plaintexts.
        const again = await content.sealMessage(HK, BINDING, text.encode("hello"));
        const other = await content.sealMessage(HK, BINDING, text.encode("jello"));
        expect(hex(again.subarray(1, 17))).not.toBe(hex(sealed.subarray(1, 17)));
        expect(hex(again.subarray(17))).not.toBe(hex(sealed.subarray(17)));
        // XOR of two ciphertexts under a shared key and nonce would be the XOR of their plaintexts.
        const xor = sealed.subarray(17, 22).map((byte, i) => byte ^ other[17 + i]!);
        expect(hex(xor)).not.toBe(hex(text.encode("hello").map((byte, i) => byte ^ text.encode("jello")[i]!)));
    });

    it("still opens the format written before the per-seal salt (known-answer vectors)", async () => {
        const stored = Buffer.from("01dea1843a3e42febe124ca989d3aabb8bd2a6fb3c7e", "hex");
        expect(stored[0]).toBe(content.LEGACY_MESSAGE_CONTENT_VERSION);
        expect(new TextDecoder().decode(await content.openMessage(HK, BINDING, stored))).toBe("hello");
        const edited = Buffer.from("016f9a9b57c3318c2c1611b50dcfb95c40f1a3", "hex");
        expect(new TextDecoder().decode(await content.openMessage(HK, { ...BINDING, revision: 2 }, edited))).toBe("v2");
        await expect(content.openMessage(HK, { ...BINDING, revision: 1 }, edited)).rejects.toBeInstanceOf(content.MessageOpenError);
        // A version byte this does not read is refused.
        const unknown = Uint8Array.from(stored);
        unknown[0] = 3;
        await expect(content.openMessage(HK, BINDING, unknown)).rejects.toBeInstanceOf(content.MessageOpenError);
        // A stored version 1 message read as version 2 (its byte changed) does not open either.
        const relabeled = Uint8Array.from(stored);
        relabeled[0] = content.MESSAGE_CONTENT_VERSION;
        await expect(content.openMessage(HK, BINDING, relabeled)).rejects.toBeInstanceOf(content.MessageOpenError);
    });

    it("refuses every flipped byte", async () => {
        const sealed = await content.sealMessage(HK, BINDING, text.encode("tamper me"));
        for (let index = 0; index < sealed.length; index++) {
            const bad = sealed.slice();
            bad[index] ^= 0x01;
            await expect(content.openMessage(HK, BINDING, bad)).rejects.toBeInstanceOf(content.MessageOpenError);
        }
        await expect(content.openMessage(HK, BINDING, sealed.subarray(0, 10))).rejects.toBeInstanceOf(content.MessageOpenError);
    });

    it("refuses a ciphertext moved to another conversation, epoch, message, sender or key", async () => {
        const sealed = await content.sealMessage(HK, BINDING, text.encode("bound"));
        const moved = [
            { ...BINDING, conversationId: "0190a5b2-0000-7000-8000-000000000002" },
            { ...BINDING, epoch: 8n },
            { ...BINDING, messageId: "0190a5b2-0000-7000-8000-0000000000ab" },
            { ...BINDING, senderLeaf: 4 },
            // A boundary shift between two fields must not read as the same binding.
            { ...BINDING, conversationId: `${BINDING.conversationId}0`, messageId: BINDING.messageId.slice(1) }
        ];
        for (const binding of moved) await expect(content.openMessage(HK, binding, sealed)).rejects.toBeInstanceOf(content.MessageOpenError);
        const other = HK.slice();
        other[0] ^= 1;
        await expect(content.openMessage(other, BINDING, sealed)).rejects.toBeInstanceOf(content.MessageOpenError);
    });

    it("binds the revision: revision 0 is the message as sent, and no revision opens or verifies as another", async () => {
        const sent = await content.sealMessage(HK, BINDING, text.encode("v0"));
        // Revision 0 binds exactly as a binding without one, so every stored message still opens.
        expect(new TextDecoder().decode(await content.openMessage(HK, { ...BINDING, revision: 0 }, sent))).toBe("v0");
        const edited = await content.sealMessage(HK, { ...BINDING, revision: 2 }, text.encode("v2"));
        expect(new TextDecoder().decode(await content.openMessage(HK, { ...BINDING, revision: 2 }, edited))).toBe("v2");
        for (const revision of [0, 1, 3]) await expect(content.openMessage(HK, { ...BINDING, revision }, edited)).rejects.toBeInstanceOf(content.MessageOpenError);
        await expect(content.openMessage(HK, { ...BINDING, revision: 1 }, sent)).rejects.toBeInstanceOf(content.MessageOpenError);
        expect(hex(await content.messageSignaturePayload({ ...BINDING, revision: 0 }, sent))).toBe(hex(await content.messageSignaturePayload(BINDING, sent)));
        expect(hex(await content.messageSignaturePayload({ ...BINDING, revision: 1 }, sent))).not.toBe(hex(await content.messageSignaturePayload(BINDING, sent)));
        for (const revision of [-1, 1.5, content.MAX_REVISION + 1])
            await expect(content.sealMessage(HK, { ...BINDING, revision }, text.encode("x"))).rejects.toThrow(RangeError);
    });

    it("verifies a signature only for the revision it was made over", async () => {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        const label = text.encode("polaris/chat-e2ee/content-signature/v1\u0000");
        const binding = { ...BINDING, revision: 4 };
        const sealed = await content.sealMessage(HK, binding, text.encode("signed"));
        const payload = await content.messageSignaturePayload(binding, sealed);
        const signed = new Uint8Array([...label, ...payload]);
        const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, signed));
        expect(await content.verifyMessageSignature(publicKey, binding, sealed, signature)).toBe(true);
        for (const revision of [0, 3, 5]) expect(await content.verifyMessageSignature(publicKey, { ...BINDING, revision }, sealed, signature)).toBe(false);
    });

    it("refuses malformed inputs before deriving anything", async () => {
        await expect(content.sealMessage(new Uint8Array(31), BINDING, text.encode("x"))).rejects.toThrow(RangeError);
        await expect(content.sealMessage(HK, { ...BINDING, senderLeaf: -1 }, text.encode("x"))).rejects.toThrow(RangeError);
        await expect(content.sealMessage(HK, { ...BINDING, messageId: "" }, text.encode("x"))).rejects.toThrow(RangeError);
        expect(content.newHistoryKey()).toHaveLength(content.HISTORY_KEY_BYTES);
        expect(hex(content.newHistoryKey())).not.toBe(hex(content.newHistoryKey()));
    });
});

describe("history-key envelopes", () => {
    it("open only for the account, conversation and epoch they were sealed to", async () => {
        const ak = account.generateAccountKey();
        const { hpkePublicKey } = await account.accountPublicKeys(ak);
        const { privateKey } = await account.accountHpkeKeyPair(ak);
        const binding = { recipient: "user-1", conversationId: BINDING.conversationId, epoch: 7n };
        const envelope = await content.sealHistoryKey(hpkePublicKey, HK, binding);
        expect(hex(await content.openHistoryKey(privateKey, envelope, binding))).toBe(hex(HK));
        for (const wrong of [{ ...binding, recipient: "user-2" }, { ...binding, conversationId: "other" }, { ...binding, epoch: 6n }])
            await expect(content.openHistoryKey(privateKey, envelope, wrong)).rejects.toThrow();
        const otherAk = await account.accountHpkeKeyPair(account.generateAccountKey());
        await expect(content.openHistoryKey(otherAk.privateKey, envelope, binding)).rejects.toThrow();
        // The unsigned format still opens through the reader of both formats, with no signer.
        const opened = await content.openHistoryKeyEnvelope(privateKey, envelope, binding);
        expect(hex(opened.key)).toBe(hex(HK));
        expect(opened.signer).toBeNull();
        expect(await content.signedHistoryKeySigner(envelope, binding)).toBeNull();
    });

    async function signingDevice(address = "user-9/device-a") {
        const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
        const signatureKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        const label = text.encode("polaris/chat-e2ee/content-signature/v1\u0000");
        // What the MLS binding's `signContent` does: its label in front of the payload.
        const sign = async (payload: Uint8Array) => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new Uint8Array([...label, ...payload])));
        return { address, signatureKey, sign };
    }

    it("signed: open with their signer for the binding they were sealed to, and verify without opening", async () => {
        const ak = account.generateAccountKey();
        const { hpkePublicKey } = await account.accountPublicKeys(ak);
        const { privateKey } = await account.accountHpkeKeyPair(ak);
        const binding = { recipient: "user-1", conversationId: BINDING.conversationId, epoch: 7n };
        const signer = await signingDevice();
        const envelope = await content.sealSignedHistoryKey(hpkePublicKey, HK, binding, signer);
        expect(envelope[0]).toBe(content.SIGNED_HISTORY_ENVELOPE);
        const opened = await content.openHistoryKeyEnvelope(privateKey, envelope, binding);
        expect(hex(opened.key)).toBe(hex(HK));
        expect(opened.signer?.address).toBe(signer.address);
        expect(hex(opened.signer!.signatureKey)).toBe(hex(signer.signatureKey));
        expect((await content.signedHistoryKeySigner(envelope, binding))?.address).toBe(signer.address);
        for (const wrong of [{ ...binding, recipient: "user-2" }, { ...binding, conversationId: "other" }, { ...binding, epoch: 8n }]) {
            await expect(content.openHistoryKeyEnvelope(privateKey, envelope, wrong)).rejects.toThrow();
            expect(await content.signedHistoryKeySigner(envelope, wrong)).toBeNull();
        }
    });

    it("signed: any changed byte, another signer key or a cut envelope is refused", async () => {
        const ak = account.generateAccountKey();
        const { hpkePublicKey } = await account.accountPublicKeys(ak);
        const { privateKey } = await account.accountHpkeKeyPair(ak);
        const binding = { recipient: "user-1", conversationId: BINDING.conversationId, epoch: 7n };
        const signer = await signingDevice();
        const envelope = await content.sealSignedHistoryKey(hpkePublicKey, HK, binding, signer);
        // A sample of positions across every part: the version, the hybrid body, the signer, its key, the signature.
        for (const index of [0, 1, 500, 1176, 1177, envelope.length - 97, envelope.length - 64, envelope.length - 1]) {
            const bad = envelope.slice();
            bad[index] ^= 0x01;
            expect(await content.signedHistoryKeySigner(bad, binding)).toBeNull();
            await expect(content.openHistoryKeyEnvelope(privateKey, bad, binding)).rejects.toThrow();
        }
        const other = await signingDevice();
        const swapped = envelope.slice();
        swapped.set(other.signatureKey, envelope.length - 96);
        expect(await content.signedHistoryKeySigner(swapped, binding)).toBeNull();
        expect(await content.signedHistoryKeySigner(envelope.subarray(0, envelope.length - 1), binding)).toBeNull();
        await expect(content.sealSignedHistoryKey(hpkePublicKey, HK, binding, { ...signer, address: "" })).rejects.toThrow(RangeError);
    });
});
