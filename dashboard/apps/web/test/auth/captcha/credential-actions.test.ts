/**
 * The server actions a person not signed in uses to raise a recovery request or
 * claim an invite: each refuses without a valid proof (the real check, against
 * the in-memory stores) before it touches the account, and serves one with a
 * proof. Setting the new password on an approved recovery needs none: the
 * approved ticket is its own proof.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", async () => (await import("./harness")).configMock);
vi.mock("@polaris/db", async () => ({
    prisma: { ...(await import("./harness")).dbMock.prisma, user: { findUnique: async () => ({ id: "user-1" }) } }
}));
vi.mock("@/lib/setting-store", async () => (await import("./harness")).settingStoreMock);
vi.mock("@/lib/rate-limit-service", async () => (await import("./harness")).rateLimitMock);
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "198.51.100.7", clientUserAgent: async () => "fixture-agent" }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/account-recovery-service", () => ({
    requestAccountRecovery: vi.fn(async () => ({ ticket: "fixture-ticket" })),
    completeAccountRecovery: vi.fn(async () => ({})),
    accountRecoveryStatus: vi.fn()
}));
vi.mock("@/lib/invite-service", () => ({
    resolveInvite: vi.fn(async () => ({ invite: { email: "new@example.test", needsPassword: false } })),
    claimInvite: vi.fn(async () => ({ email: "new@example.test" }))
}));
vi.mock("@/lib/pwned-passwords", () => ({ passwordIsBreached: async () => false }));
vi.mock("@/lib/waf-intel-service", () => ({ liftBanOnSignIn: vi.fn() }));

const harness = await import("./harness");
const pow = await import("@/lib/captcha/pow");
const shared = await import("@/lib/captcha/shared");
const secrets = await import("@/lib/captcha/secrets");
const providers = await import("@/lib/captcha/providers");
const recovery = await import("@/lib/account-recovery-service");
const invites = await import("@/lib/invite-service");
const recoverActions = await import("@/app/oauth/recover/actions");
const inviteActions = await import("@/app/oauth/accept-invite/actions");

const CODE = "ABCD-EFGH-JKLM";
const CLAIM = { code: CODE, name: "Nora Example", username: "nora", password: "a long fixture passphrase 9" };

async function freshProof(level = 0): Promise<string> {
    return shared.encodeProof({ pow: await harness.solve(await pow.createPowChallenge(level)) });
}

beforeEach(() => {
    harness.resetStores();
    secrets.forgetPowSecrets();
    providers.forgetCaptchaConfig();
    vi.clearAllMocks();
});

describe("account recovery", () => {
    it("refuses a request without a proof, or with a forged one, before it is raised", async () => {
        for (const proof of [undefined, "not-a-proof"]) {
            const result = await recoverActions.requestRecoveryAction({ identifier: "ana@example.test" }, proof);
            expect(result).toEqual({ ticket: "", error: "captcha.refused" });
        }
        expect(recovery.requestAccountRecovery).not.toHaveBeenCalled();
    });

    it("raises the request with a proof, and a proof spent once is not spent again", async () => {
        const proof = await freshProof();
        expect(await recoverActions.requestRecoveryAction({ identifier: "ana@example.test" }, proof)).toEqual({
            ticket: "fixture-ticket"
        });
        expect(recovery.requestAccountRecovery).toHaveBeenCalledTimes(1);
        expect((await recoverActions.requestRecoveryAction({ identifier: "ana@example.test" }, proof)).error).toBe(
            "captcha.refused"
        );
        expect(recovery.requestAccountRecovery).toHaveBeenCalledTimes(1);
    });

    it("sets the new password on an approved ticket without a proof", async () => {
        expect(await recoverActions.completeRecoveryAction({ ticket: "fixture-ticket", newPassword: "a new long passphrase" })).toEqual(
            {}
        );
        expect(recovery.completeAccountRecovery).toHaveBeenCalledTimes(1);
    });
});

describe("invites", () => {
    it("refuses a code lookup and a claim without a proof, before the invite is read", async () => {
        expect(await inviteActions.lookupInviteCodeAction(CODE)).toEqual({ error: "captcha.refused" });
        expect(await inviteActions.acceptInviteAction(CLAIM, "not-a-proof")).toEqual({ error: "captcha.refused" });
        expect(invites.resolveInvite).not.toHaveBeenCalled();
        expect(invites.claimInvite).not.toHaveBeenCalled();
    });

    it("looks a code up and claims the invite with a proof each", async () => {
        expect(await inviteActions.lookupInviteCodeAction(CODE, await freshProof())).toEqual({
            invite: { email: "new@example.test", needsPassword: false }
        });
        expect(await inviteActions.acceptInviteAction(CLAIM, await freshProof())).toEqual({ email: "new@example.test" });
    });

    it("counts a code that does not exist toward a harder proof", async () => {
        vi.mocked(invites.resolveInvite).mockResolvedValue({ invite: null, refusal: "unavailable" } as never);
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const answer = await inviteActions.lookupInviteCodeAction(CODE, await freshProof());
            expect(answer.invite).toBeUndefined();
            expect(answer.error).not.toBe("captcha.refused");
        }
        // Past the three free failures, a level-0 proof is too easy for this address.
        expect((await inviteActions.lookupInviteCodeAction(CODE, await freshProof(0))).error).toBe("captcha.refused");
        const harder = await (await import("@/lib/captcha/guard")).requiredLevel("198.51.100.7", null);
        expect(harder).toBeGreaterThan(0);
        const answer = await inviteActions.lookupInviteCodeAction(CODE, await freshProof(harder));
        expect(answer.error).not.toBe("captcha.refused");
    });
});
