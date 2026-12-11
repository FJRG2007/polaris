/**
 * The better-auth credential guard: every guarded endpoint refuses a request
 * without a proof (before better-auth sees it) and serves one with a proof,
 * while the sign-ins that already carry their own proof pass untouched -
 * passkeys, QR / device approval, single sign-on, the magic link's verify step
 * and the second-factor step.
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
const shared = await import("@/lib/captcha/shared");

const BASE = "https://polaris.example.test/api/auth";

function post(path: string, proof: string | null, body: unknown = { email: "ana@example.test", password: "fixture-password" }) {
    return new Request(`${BASE}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(proof ? { [shared.CAPTCHA_HEADER]: proof } : {}) },
        body: JSON.stringify(body)
    });
}

async function freshProof(level = 0): Promise<string> {
    return shared.encodeProof({ pow: await harness.solve(await pow.createPowChallenge(level)) });
}

beforeEach(() => {
    harness.resetStores();
    secrets.forgetPowSecrets();
    providers.forgetCaptchaConfig();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("guarded endpoints", () => {
    for (const path of shared.GUARDED_AUTH_PATHS) {
        it(`${path} refuses without a proof and is served with one`, async () => {
            const run = vi.fn(async () => Response.json({ ok: true }));
            const refused = await guard.guardCredentialRequest(post(path, null), run);
            expect(refused.status).toBe(403);
            expect(await refused.json()).toMatchObject({ code: shared.CAPTCHA_REFUSED, reason: "missing" });
            expect(run).not.toHaveBeenCalled();

            const served = await guard.guardCredentialRequest(post(path, await freshProof()), run);
            expect(served.status).toBe(200);
            expect(run).toHaveBeenCalledTimes(1);
        });
    }

    it("refuses a proof that is not one", async () => {
        const run = vi.fn(async () => Response.json({ ok: true }));
        expect((await guard.guardCredentialRequest(post("/sign-in/email", "not-a-proof"), run)).status).toBe(403);
        expect(run).not.toHaveBeenCalled();
    });

    it("refuses the same proof spent twice", async () => {
        const run = vi.fn(async () => Response.json({ ok: true }));
        const proof = await freshProof();
        expect((await guard.guardCredentialRequest(post("/sign-in/email", proof), run)).status).toBe(200);
        const again = await guard.guardCredentialRequest(post("/sign-in/email", proof), run);
        expect(await again.json()).toMatchObject({ reason: "replayed" });
    });

    it("counts a refused password toward the next proof's difficulty, and nothing else", async () => {
        const wrong = vi.fn(async () => Response.json({ code: "INVALID_EMAIL_OR_PASSWORD" }, { status: 401 }));
        for (let i = 0; i < 3; i++) await guard.guardCredentialRequest(post("/sign-in/email", await freshProof()), wrong);
        expect(await guard.requiredLevel(null, "ana@example.test")).toBe(1);
        // A mailed link that fails does not raise the password count.
        await guard.guardCredentialRequest(post("/sign-in/magic-link", await freshProof(1)), wrong);
        expect(await guard.requiredLevel(null, "ana@example.test")).toBe(1);
        const easy = await guard.guardCredentialRequest(post("/sign-in/email", await freshProof(0)), wrong);
        expect(await easy.json()).toMatchObject({ reason: "too-easy" });
    });
});

describe("flows that carry their own proof", () => {
    const exempt = [
        "/sign-in/passkey",
        "/passkey/verify-authentication",
        "/passkey/generate-authenticate-options",
        "/device/code",
        "/device/token",
        "/device/approve",
        "/sign-in/social",
        "/sign-in/sso",
        "/sign-in/oauth2",
        "/sso/saml2/callback/idp",
        "/two-factor/verify-totp",
        "/two-factor/verify-otp",
        "/two-factor/verify-backup-code",
        "/reset-password",
        "/sign-out",
        "/get-session"
    ];
    for (const path of exempt) {
        it(`${path} is served without a proof`, async () => {
            const run = vi.fn(async () => Response.json({ ok: true }));
            expect((await guard.guardCredentialRequest(post(path, null), run)).status).toBe(200);
            expect(run).toHaveBeenCalledTimes(1);
        });
    }

    it("the magic link's verify step (a GET with its token) is served without a proof", async () => {
        const run = vi.fn(async () => new Response(null, { status: 302 }));
        const verify = new Request(`${BASE}/magic-link/verify?token=fixture-token`);
        expect((await guard.guardCredentialRequest(verify, run)).status).toBe(302);
    });
});
