/**
 * A new signed-in device receiving the account key from another device of the
 * account with nobody scanning anything. What a malicious server can do is
 * swap the new device's key (the codes then differ, which strict mode shows
 * on both screens), forge or replay a convenient statement (never believed
 * over a stricter one), and hand over a key of its own (refused by the
 * verifier, as in the QR hand-over).
 */

import * as qr from "../src/qr-approval";
import { describe, expect, it } from "vitest";
import * as account from "../src/account-key";
import * as handover from "../src/device-handover";

const USER = "0190a1b2-0000-7000-8000-000000000001";
const REQUEST = "0190a1b2-0000-7000-8000-0000000000f1";
const APPROVER = "approver-device";
const AK = new Uint8Array(32).map((_, index) => index + 7);

async function verifierFor(accountKey: Uint8Array): Promise<account.AccountKeyVerifier> {
    const published = await account.accountPublicKeys(accountKey);
    return { verify: async (userId, akVersion, keys) => userId === USER && akVersion === 1 && account.samePublicKeys(published, keys) };
}

describe("device hand-over", () => {
    it("derives the same offer from the same seed, so a reload keeps its request", async () => {
        const { seed, newDeviceId } = handover.newOfferSeed();
        const a = await handover.offerFromSeed(seed, newDeviceId);
        const b = await handover.offerFromSeed(seed, newDeviceId);
        expect(a.publicKey).toEqual(b.publicKey);
        expect(a.publicKey).toHaveLength(qr.QR_OFFER_PUBLIC_KEY_BYTES);
        await expect(handover.offerFromSeed(seed.slice(1), newDeviceId)).rejects.toThrow();
    });

    it("hands the account key over from the relayed public key alone, and the new device keeps only the published key", async () => {
        const { seed, newDeviceId } = handover.newOfferSeed();
        const offer = await handover.offerFromSeed(seed, newDeviceId);
        // The approving device computes the commitment from what the server relayed.
        const commitment = await qr.offerCommitment(REQUEST, newDeviceId, offer.publicKey);
        const approval = await qr.sealQrApproval({
            accountKey: AK,
            akVersion: 1,
            userId: USER,
            flowId: REQUEST,
            approverDeviceId: APPROVER,
            offerPublicKey: offer.publicKey,
            scanned: { commitment, newDeviceId }
        });
        // After a reload: the offer comes back from the seed.
        const restored = await handover.offerFromSeed(seed, newDeviceId);
        const opened = await qr.openQrApproval({ offer: restored, flowId: REQUEST, userId: USER, approval, verifier: await verifierFor(AK) });
        expect(opened.accountKey).toEqual(AK);

        // A key of the server's own making does not pass the verifier.
        const forged = new Uint8Array(32).fill(9);
        const fake = await qr.sealQrApproval({
            accountKey: forged,
            akVersion: 1,
            userId: USER,
            flowId: REQUEST,
            approverDeviceId: APPROVER,
            offerPublicKey: offer.publicKey,
            scanned: { commitment, newDeviceId }
        });
        await expect(qr.openQrApproval({ offer: restored, flowId: REQUEST, userId: USER, approval: fake, verifier: await verifierFor(AK) })).rejects.toThrow(qr.QrApprovalError);
    });

    it("shows the same code on both screens for the same key, and another code for a swapped one", async () => {
        const real = handover.newOfferSeed();
        const swapped = handover.newOfferSeed();
        const realOffer = await handover.offerFromSeed(real.seed, real.newDeviceId);
        const swappedOffer = await handover.offerFromSeed(swapped.seed, real.newDeviceId);
        const onNewDevice = await handover.handoverCode(await qr.offerCommitment(REQUEST, real.newDeviceId, realOffer.publicKey));
        const onApprover = await handover.handoverCode(await qr.offerCommitment(REQUEST, real.newDeviceId, realOffer.publicKey));
        const onFooledApprover = await handover.handoverCode(await qr.offerCommitment(REQUEST, real.newDeviceId, swappedOffer.publicKey));
        expect(onNewDevice).toMatch(/^\d{4} \d{4} \d{4}$/);
        expect(onApprover).toBe(onNewDevice);
        expect(onFooledApprover).not.toBe(onNewDevice);
    });

    it("signs the trust mode with the account key and refuses a tampered or foreign statement", async () => {
        const keys = await account.accountPublicKeys(AK);
        const statement = { userId: USER, mode: "convenient" as const, revision: 2, akVersion: 1 };
        const signature = await handover.signTrustStatement(AK, statement);
        expect(await handover.verifyTrustStatement(keys.signPublicKey, statement, signature)).toBe(true);
        expect(await handover.verifyTrustStatement(keys.signPublicKey, { ...statement, revision: 3 }, signature)).toBe(false);
        expect(await handover.verifyTrustStatement(keys.signPublicKey, { ...statement, mode: "strict" }, signature)).toBe(false);
        const other = await account.accountPublicKeys(new Uint8Array(32).fill(1));
        expect(await handover.verifyTrustStatement(other.signPublicKey, statement, signature)).toBe(false);
        expect(() => handover.trustStatementBytes({ ...statement, mode: "open" as never })).toThrow();
    });

    it("believes strict from anywhere and convenient only from a verified, newer statement", () => {
        const none = handover.effectiveTrust(null, null);
        expect(none).toEqual({ mode: "convenient", revision: 0 });
        expect(handover.effectiveTrust({ mode: "strict", revision: 1, verified: false }, null)).toEqual({ mode: "strict", revision: 1 });
        // A forged downgrade is not believed.
        expect(handover.effectiveTrust({ mode: "convenient", revision: 5, verified: false }, { mode: "strict", revision: 1 })).toEqual({ mode: "strict", revision: 1 });
        // A replayed older convenient statement is not believed.
        expect(handover.effectiveTrust({ mode: "convenient", revision: 1, verified: true }, { mode: "strict", revision: 2 })).toEqual({ mode: "strict", revision: 2 });
        // The owner's own newer downgrade is.
        expect(handover.effectiveTrust({ mode: "convenient", revision: 3, verified: true }, { mode: "strict", revision: 2 })).toEqual({ mode: "convenient", revision: 3 });
        // A server that drops the row cannot drop strict either.
        expect(handover.effectiveTrust(null, { mode: "strict", revision: 2 })).toEqual({ mode: "strict", revision: 2 });
    });
});
