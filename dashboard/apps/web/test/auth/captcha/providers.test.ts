/**
 * Third-party verification against each provider's documented siteverify /
 * assessment answer (docs/auth-captcha.md), and the fallback the guard takes
 * when a provider cannot answer: the proof of work decides, and a request with
 * no token at all owes two more levels of work.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", async () => (await import("./harness")).configMock);
vi.mock("@polaris/db", async () => (await import("./harness")).dbMock);
vi.mock("@/lib/setting-store", async () => (await import("./harness")).settingStoreMock);
vi.mock("@/lib/rate-limit-service", async () => (await import("./harness")).rateLimitMock);

const harness = await import("./harness");
const pow = await import("@/lib/captcha/pow");
const guard = await import("@/lib/captcha/guard");
const secrets = await import("@/lib/captcha/secrets");
const providers = await import("@/lib/captcha/providers");

const HCAPTCHA = { provider: "hcaptcha", siteKey: "site-1", projectId: null, secret: "secret-1" } as const;
const TURNSTILE = { provider: "turnstile", siteKey: "site-2", projectId: null, secret: "secret-2" } as const;
const RECAPTCHA = { provider: "recaptcha-enterprise", siteKey: "site-3", projectId: "proj-3", secret: "api-3" } as const;

beforeEach(() => {
    harness.resetStores();
    secrets.forgetPowSecrets();
    providers.forgetCaptchaConfig();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("provider verification", () => {
    it("posts the documented hCaptcha form and passes on success", async () => {
        const fetcher = harness.answering(200, { success: true });
        expect(await providers.verifyToken(HCAPTCHA, "tok", "203.0.113.9", fetcher)).toEqual({ kind: "pass" });
        const [url, init] = fetcher.calls[0]!;
        expect(url).toBe("https://api.hcaptcha.com/siteverify");
        const form = new URLSearchParams(String(init.body));
        expect(Object.fromEntries(form)).toEqual({ secret: "secret-1", response: "tok", remoteip: "203.0.113.9", sitekey: "site-1" });
    });

    it("posts the documented Turnstile form and refuses a bad token", async () => {
        const fetcher = harness.answering(200, { success: false, "error-codes": ["invalid-input-response"] });
        expect(await providers.verifyToken(TURNSTILE, "tok", null, fetcher)).toEqual({ kind: "fail", reason: "invalid-input-response" });
        expect(fetcher.calls[0]![0]).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    });

    it("reads an error about our own secret as unavailable, not as a bad visitor", async () => {
        const fetcher = harness.answering(200, { success: false, "error-codes": ["invalid-input-secret"] });
        expect((await providers.verifyToken(HCAPTCHA, "tok", null, fetcher)).kind).toBe("unavailable");
    });

    it("creates a reCAPTCHA Enterprise assessment and checks validity, action and score", async () => {
        const good = harness.answering(200, { tokenProperties: { valid: true, action: providers.RECAPTCHA_ACTION }, riskAnalysis: { score: 0.9 } });
        expect(await providers.verifyToken(RECAPTCHA, "tok", null, good)).toEqual({ kind: "pass" });
        expect(good.calls[0]![0]).toBe("https://recaptchaenterprise.googleapis.com/v1/projects/proj-3/assessments?key=api-3");
        expect(JSON.parse(String(good.calls[0]![1].body))).toEqual({
            event: { token: "tok", siteKey: "site-3", expectedAction: providers.RECAPTCHA_ACTION }
        });
        const low = harness.answering(200, { tokenProperties: { valid: true, action: providers.RECAPTCHA_ACTION }, riskAnalysis: { score: 0.1 } });
        expect(await providers.verifyToken(RECAPTCHA, "tok", null, low)).toEqual({ kind: "fail", reason: "low-score" });
        const action = harness.answering(200, { tokenProperties: { valid: true, action: "other" }, riskAnalysis: { score: 0.9 } });
        expect(await providers.verifyToken(RECAPTCHA, "tok", null, action)).toEqual({ kind: "fail", reason: "action-mismatch" });
        const invalid = harness.answering(200, { tokenProperties: { valid: false, invalidReason: "EXPIRED" } });
        expect(await providers.verifyToken(RECAPTCHA, "tok", null, invalid)).toEqual({ kind: "fail", reason: "EXPIRED" });
    });

    it("reads a network failure, a timeout or a 5xx as unavailable", async () => {
        expect(await providers.verifyToken(TURNSTILE, "tok", null, harness.offline())).toEqual({ kind: "unavailable", reason: "network" });
        const timeout = (async () => {
            throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }) as unknown as typeof fetch;
        expect(await providers.verifyToken(HCAPTCHA, "tok", null, timeout)).toEqual({ kind: "unavailable", reason: "network" });
        expect(await providers.verifyToken(HCAPTCHA, "tok", null, harness.answering(503, {}))).toEqual({ kind: "unavailable", reason: "http-503" });
    });

    it("tests keys: good keys, a refused secret and an unreachable provider", async () => {
        const badToken = harness.answering(200, { success: false, "error-codes": ["invalid-input-response"] });
        expect(await providers.testCaptchaKeys(HCAPTCHA, badToken)).toBe("ok");
        const badSecret = harness.answering(200, { success: false, "error-codes": ["invalid-input-secret"] });
        expect(await providers.testCaptchaKeys(HCAPTCHA, badSecret)).toBe("bad-secret");
        expect(await providers.testCaptchaKeys(RECAPTCHA, harness.answering(403, { error: { status: "PERMISSION_DENIED" } }))).toBe("bad-secret");
        expect(await providers.testCaptchaKeys(TURNSTILE, harness.offline())).toBe("unreachable");
    });

    it("keeps the secret sealed in storage and runs the proof of work when nothing is saved", async () => {
        expect((await providers.getCaptchaConfig()).provider).toBe("pow");
        await providers.saveCaptchaConfig(HCAPTCHA);
        expect(harness.settings.get("captcha.provider")).not.toContain("secret-1");
        expect(await providers.getCaptchaConfig()).toEqual(HCAPTCHA);
    });
});

describe("fallback to the proof of work", () => {
    beforeEach(async () => {
        await providers.saveCaptchaConfig(TURNSTILE);
    });

    it("accepts a good token without looking at the work", async () => {
        const fetcher = harness.answering(200, { success: true });
        expect(await guard.checkCaptcha({ proof: { token: "tok" }, ip: null, identifier: null, fetcher })).toEqual({ ok: true });
    });

    it("refuses a bad token even with valid work beside it", async () => {
        const work = await harness.solve(await pow.createPowChallenge(0));
        const fetcher = harness.answering(200, { success: false, "error-codes": ["invalid-input-response"] });
        expect(await guard.checkCaptcha({ proof: { token: "tok", pow: work }, ip: null, identifier: null, fetcher })).toEqual({
            ok: false,
            reason: "token"
        });
    });

    it("lets the work decide when the provider cannot be reached", async () => {
        const work = await harness.solve(await pow.createPowChallenge(0));
        const fetcher = harness.offline();
        expect(await guard.checkCaptcha({ proof: { token: "tok", pow: work }, ip: null, identifier: null, fetcher })).toEqual({ ok: true });
        expect(await guard.checkCaptcha({ proof: { token: "tok" }, ip: null, identifier: null, fetcher })).toEqual({ ok: false, reason: "missing" });
    });

    it("asks two more levels of work from a request without a token", async () => {
        const easy = await harness.solve(await pow.createPowChallenge(0));
        expect(await guard.checkCaptcha({ proof: { pow: easy }, ip: null, identifier: null })).toEqual({ ok: false, reason: "too-easy" });
        const hard = await harness.solve(await pow.createPowChallenge(guard.MISSING_TOKEN_PENALTY));
        expect(await guard.checkCaptcha({ proof: { pow: hard }, ip: null, identifier: null })).toEqual({ ok: true });
    });
});

describe("adaptive difficulty", () => {
    it("is free for three failures, then rises one level per failure, per address and per account", async () => {
        expect(await guard.requiredLevel("198.51.100.7", "ana@example.test")).toBe(0);
        for (let i = 0; i < 3; i++) await guard.noteCredentialFailure("198.51.100.7", "ana@example.test");
        expect(await guard.requiredLevel("198.51.100.7", null)).toBe(1);
        // The account carries its count to another address.
        expect(await guard.requiredLevel("192.0.2.1", "ANA@example.test")).toBe(1);
        await guard.noteCredentialFailure("198.51.100.7", null);
        expect(await guard.requiredLevel("198.51.100.7", null)).toBe(2);
        expect(await guard.requiredLevel("192.0.2.1", null)).toBe(0);
    });

    it("refuses work solved before the failures started", async () => {
        const early = await harness.solve(await pow.createPowChallenge(0));
        for (let i = 0; i < 4; i++) await guard.noteCredentialFailure("198.51.100.7", null);
        expect(await guard.checkCaptcha({ proof: { pow: early }, ip: "198.51.100.7", identifier: null })).toEqual({ ok: false, reason: "too-easy" });
    });
});
