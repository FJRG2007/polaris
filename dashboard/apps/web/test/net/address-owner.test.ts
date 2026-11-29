/**
 * The call-port check knocks on the public address; an answer proves a forward
 * exists, not that it reaches this Polaris. With two boxes behind one router it
 * can land on the other one, so the address is asked to sign a fresh nonce as
 * this instance. These cover how that answer is read.
 */

import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { challengeMessage } from "@polaris/core/instance-fallback";

vi.mock("@/lib/instance-identity", () => ({ ensureInstanceIdentity: async () => null }));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => [] }));

const { judgeAnswer, addressOwner } = await import("@/lib/net/address-owner");

function keys() {
    const pair = generateKeyPairSync("ed25519");
    const raw = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    return { privateKey: pair.privateKey, publicKey: Buffer.from(raw).toString("base64url") };
}

const mine = keys();
const theirs = keys();
const OWN = { id: "box-a", publicKey: mine.publicKey };
const NONCE = "bm9uY2Utbm9uY2Utbm9uY2Utbm9uY2U";
const ORIGIN = "https://polaris.example.com";

function signed(id: string, privateKey: typeof mine.privateKey, nonce = NONCE) {
    const signature = sign(null, Buffer.from(challengeMessage(id, ORIGIN, nonce)), privateKey).toString(
        "base64url"
    );
    return { status: 200, body: JSON.stringify({ id, origin: ORIGIN, nonce, signature }) };
}

describe("reading the address's answer", () => {
    it("is this instance when it signs our nonce with our key", async () => {
        expect(await judgeAnswer(signed("box-a", mine.privateKey), OWN, NONCE)).toBe("this");
    });

    it("is another machine when another Polaris signs", async () => {
        expect(await judgeAnswer(signed("box-b", theirs.privateKey), OWN, NONCE)).toBe("other");
    });

    it("is another machine when it claims our id without our key", async () => {
        expect(await judgeAnswer(signed("box-a", theirs.privateKey), OWN, NONCE)).toBe("other");
    });

    it("is another machine when it replays a signature over an older nonce", async () => {
        const replay = signed("box-a", mine.privateKey, "b2xkLW9sZC1vbGQtb2xkLW9sZC1vbGQ");
        expect(await judgeAnswer(replay, OWN, NONCE)).toBe("other");
    });

    it("is another machine when something that is not this Polaris answers", async () => {
        expect(await judgeAnswer({ status: 404, body: "404 page not found" }, OWN, NONCE)).toBe("other");
        expect(await judgeAnswer({ status: 200, body: "<html>router</html>" }, OWN, NONCE)).toBe("other");
    });

    it("cannot tell from silence, a rate limit or a server error", async () => {
        expect(await judgeAnswer(null, OWN, NONCE)).toBe("unknown");
        expect(await judgeAnswer({ status: 429, body: "" }, OWN, NONCE)).toBe("unknown");
        expect(await judgeAnswer({ status: 503, body: "" }, OWN, NONCE)).toBe("unknown");
    });

    it("asks nothing without an identity or a public name to ask on", async () => {
        expect(await addressOwner("203.0.113.7")).toBe("unknown");
    });
});
