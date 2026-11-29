/**
 * The admin card's Test and Save: only an administrator reaches them, keys are
 * tested against the provider before anything is stored (Save tests again
 * rather than trusting the screen), a secret left empty keeps the stored one for
 * the same provider only, and the audit entry never carries the secret.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = { allowed: true };

vi.mock("@polaris/config", async () => (await import("./harness")).configMock);
vi.mock("@polaris/db", async () => (await import("./harness")).dbMock);
vi.mock("@/lib/setting-store", async () => (await import("./harness")).settingStoreMock);
vi.mock("@/lib/rate-limit-service", async () => (await import("./harness")).rateLimitMock);
vi.mock("@/lib/session", () => ({
    requireAdmin: vi.fn(async () => {
        if (!admin.allowed) throw new Error("NEXT_REDIRECT");
        return { id: "admin-1" };
    })
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn(async () => undefined) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

const harness = await import("./harness");
const providers = await import("@/lib/captcha/providers");
const audit = await import("@/lib/audit-service");
const actions = await import("@/app/(app)/admin/security/captcha-actions");

const HCAPTCHA = { provider: "hcaptcha", siteKey: "10000000-ffff-ffff-ffff-000000000001", secret: "fixture-secret-1" };
const goodKeys = () => harness.answering(200, { success: false, "error-codes": ["invalid-input-response"] });
const badSecret = () => harness.answering(200, { success: false, "error-codes": ["invalid-input-secret"] });

function sentSecret(stub: ReturnType<typeof harness.answering>): string | null {
    const body = stub.calls[0]?.[1].body;
    return body instanceof URLSearchParams ? body.get("secret") : new URLSearchParams(String(body)).get("secret");
}

beforeEach(() => {
    harness.resetStores();
    providers.forgetCaptchaConfig();
    admin.allowed = true;
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

describe("the sign-in check admin actions", () => {
    it("refuse anybody who is not an administrator, before reading or storing anything", async () => {
        admin.allowed = false;
        const stub = goodKeys();
        vi.stubGlobal("fetch", stub);
        await expect(actions.testCaptchaAction(HCAPTCHA)).rejects.toThrow("NEXT_REDIRECT");
        await expect(actions.saveCaptchaAction(HCAPTCHA)).rejects.toThrow("NEXT_REDIRECT");
        expect(stub.calls).toHaveLength(0);
        expect(harness.settings.size).toBe(0);
    });

    it("refuse a malformed form, and a new provider with no secret", async () => {
        expect(await actions.saveCaptchaAction({ provider: "hcaptcha", siteKey: "has spaces" })).toEqual({
            error: "security.captcha.errors.checkForm"
        });
        expect(await actions.saveCaptchaAction({ provider: "other" })).toEqual({ error: "security.captcha.errors.checkForm" });
        expect(await actions.testCaptchaAction({ provider: "hcaptcha", siteKey: HCAPTCHA.siteKey })).toEqual({
            error: "security.captcha.errors.secretRequired"
        });
        expect(harness.settings.size).toBe(0);
    });

    it("test keys without saving them, naming a refused secret and an unreachable provider", async () => {
        vi.stubGlobal("fetch", goodKeys());
        expect(await actions.testCaptchaAction(HCAPTCHA)).toEqual({ ok: "security.captcha.testPassed" });
        vi.stubGlobal("fetch", badSecret());
        expect(await actions.testCaptchaAction(HCAPTCHA)).toEqual({ error: "security.captcha.errors.badSecret" });
        vi.stubGlobal("fetch", harness.offline());
        expect(await actions.testCaptchaAction(HCAPTCHA)).toEqual({ error: "security.captcha.errors.unreachable" });
        expect(harness.settings.size).toBe(0);
    });

    it("save only keys the provider accepts, sealed, with an audit entry that has no secret", async () => {
        vi.stubGlobal("fetch", badSecret());
        expect(await actions.saveCaptchaAction(HCAPTCHA)).toEqual({ error: "security.captcha.errors.badSecret" });
        expect(harness.settings.size).toBe(0);
        expect(audit.recordAudit).not.toHaveBeenCalled();

        vi.stubGlobal("fetch", goodKeys());
        expect(await actions.saveCaptchaAction(HCAPTCHA)).toEqual({ ok: "security.saved" });
        const raw = [...harness.settings.values()].join("");
        expect(raw).not.toContain(HCAPTCHA.secret);
        expect(await providers.getCaptchaConfig()).toEqual({ ...HCAPTCHA, projectId: null });
        expect(audit.recordAudit).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(vi.mocked(audit.recordAudit).mock.calls[0])).not.toContain(HCAPTCHA.secret);
    });

    it("keep the stored secret for the same provider, and ask for one when the provider changes", async () => {
        vi.stubGlobal("fetch", goodKeys());
        await actions.saveCaptchaAction(HCAPTCHA);
        const stub = goodKeys();
        vi.stubGlobal("fetch", stub);
        expect(await actions.saveCaptchaAction({ provider: "hcaptcha", siteKey: HCAPTCHA.siteKey })).toEqual({ ok: "security.saved" });
        expect(sentSecret(stub)).toBe(HCAPTCHA.secret);
        expect(await actions.saveCaptchaAction({ provider: "turnstile", siteKey: "0x4AAAAAAAfixture" })).toEqual({
            error: "security.captcha.errors.secretRequired"
        });
        expect((await providers.getCaptchaConfig()).provider).toBe("hcaptcha");
    });

    it("switch back to the built-in check without asking any provider", async () => {
        vi.stubGlobal("fetch", goodKeys());
        await actions.saveCaptchaAction(HCAPTCHA);
        const stub = goodKeys();
        vi.stubGlobal("fetch", stub);
        expect(await actions.saveCaptchaAction({ provider: "pow" })).toEqual({ ok: "security.saved" });
        expect(stub.calls).toHaveLength(0);
        expect(await providers.getCaptchaConfig()).toEqual(providers.POW_CONFIG);
    });
});
