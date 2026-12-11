/**
 * The built-in proof of work: a solved challenge passes once, and never when it
 * expired, was already spent, was signed by somebody else, or was handed out at
 * a lower difficulty than the caller now owes.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", async () => (await import("./harness")).configMock);
vi.mock("@polaris/db", async () => (await import("./harness")).dbMock);
vi.mock("@/lib/setting-store", async () => (await import("./harness")).settingStoreMock);

const harness = await import("./harness");
const pow = await import("@/lib/captcha/pow");
const secrets = await import("@/lib/captcha/secrets");

beforeEach(() => {
    harness.resetStores();
    secrets.forgetPowSecrets();
});

describe("proof of work", () => {
    it("accepts a solved challenge once and refuses it the second time", async () => {
        const payload = await harness.solve(await pow.createPowChallenge(0));
        expect(await pow.verifyPow(payload, 0)).toBe("ok");
        expect(await pow.verifyPow(payload, 0)).toBe("replayed");
    });

    it("refuses a challenge after it expired", async () => {
        const handedOut = Date.now() - pow.CHALLENGE_TTL_MS - 60_000;
        const payload = await harness.solve(await pow.createPowChallenge(0, handedOut));
        expect(await pow.verifyPow(payload, 0)).toBe("expired");
    });

    it("refuses a challenge signed with another secret", async () => {
        const payload = await harness.solve(await pow.createPowChallenge(0));
        harness.settings.clear();
        secrets.forgetPowSecrets();
        expect(await pow.verifyPow(payload, 0)).toBe("invalid");
    });

    it("refuses a challenge whose signed data was edited", async () => {
        const payload = await harness.solve(await pow.createPowChallenge(0));
        const forged = {
            ...payload,
            challenge: { ...payload.challenge, parameters: { ...payload.challenge.parameters, data: { level: 6 } } }
        };
        expect(await pow.verifyPow(forged, 6)).toBe("invalid");
    });

    it("refuses an answer that is not the work's", async () => {
        const payload = await harness.solve(await pow.createPowChallenge(0));
        const wrong = { ...payload, solution: { ...payload.solution, derivedKey: "00".repeat(32) } };
        expect(await pow.verifyPow(wrong, 0)).toBe("invalid");
    });

    it("refuses work done at a lower difficulty than the caller owes", async () => {
        const payload = await harness.solve(await pow.createPowChallenge(0));
        expect(await pow.verifyPow(payload, 1)).toBe("too-easy");
    });

    it("hands out harder work at higher levels, capped", async () => {
        const easy = await pow.createPowChallenge(0);
        const hard = await pow.createPowChallenge(99);
        expect(easy.parameters.data?.level).toBe(0);
        expect(hard.parameters.data?.level).toBe(pow.MAX_LEVEL);
    });

    it("keeps verifying a challenge handed out just before the weekly rotation", async () => {
        const payload = await harness.solve(await pow.createPowChallenge(0));
        const week = 7 * 24 * 60 * 60 * 1000;
        secrets.forgetPowSecrets();
        await secrets.powSecrets(Date.now() + week + 1000);
        expect(await pow.verifyPow(payload, 0)).toBe("ok");
    });

    it("stores its secret sealed, never in the clear", async () => {
        await pow.createPowChallenge(0);
        const stored = JSON.parse(harness.settings.get("captcha.pow.secrets") ?? "{}");
        expect(stored.current).toMatchObject({ c: expect.any(String), n: expect.any(String), k: expect.any(String) });
    });

    it("is earned on a page without Web Crypto (a LAN address over plain http), and verifies the same", async () => {
        const { solveChallenge } = await import("altcha-lib");
        const client = await import("@/lib/captcha/client");
        const webDerive = client.pageDeriveKey(globalThis);
        const portable = client.pageDeriveKey({});
        expect(portable).not.toBe(webDerive);
        const parameters = { algorithm: "PBKDF2/SHA-256", cost: 1000, keyLength: 32 } as never;
        const salt = new TextEncoder().encode("fixture-salt");
        const password = new TextEncoder().encode("fixture-password");
        expect((await portable(parameters, salt, password)).derivedKey).toEqual((await webDerive(parameters, salt, password)).derivedKey);

        const challenge = await pow.createPowChallenge(0);
        const solution = await solveChallenge({ challenge: challenge as never, deriveKey: portable });
        expect(solution).not.toBeNull();
        expect(await pow.verifyPow({ challenge, solution } as never, 0)).toBe("ok");
    });
});
