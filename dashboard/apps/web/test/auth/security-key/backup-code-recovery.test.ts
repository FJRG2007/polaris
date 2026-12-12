/**
 * A backup code as the last resort on the security-key screen: it is spent
 * once, it is throttled per account and per address, it never lets the
 * session in on its own - it only opens the way to register a new key - and
 * advanced protection does not accept it at all.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "00000000-0000-7000-8000-0000000000a1";
const SESSION = "00000000-0000-7000-8000-0000000000b1";

let signedIn = true;
let owesKey = true;
let advanced = false;
let accountThrottled = false;
let addressThrottled = false;
let unspent = new Set<string>();
let recoveryAt: Date | null = null;
let rateKeys: string[] = [];
let audits: Record<string, unknown>[] = [];

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/session", () => ({
    resolveSession: async () =>
        signedIn ? { id: USER, sessionId: SESSION, email: "user@example.test" } : null
}));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.9" }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => key
}));
vi.mock("@/lib/instance-security", () => ({
    owesPhishingResistantSignIn: async () => owesKey
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string) => {
        rateKeys.push(key);
        const blocked = key.startsWith("key-backup-ip:") ? addressThrottled : accountThrottled;
        return { ok: !blocked, retryAfterMs: blocked ? 600_000 : 0 };
    }
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: Record<string, unknown>) => {
        audits.push(event);
    }
}));
vi.mock("@/lib/passkey-announce", () => ({ announceNewPasskey: async () => undefined }));
vi.mock("@/lib/chat/e2ee/opaque-password", () => ({ withGatePasswordOrProof: async () => true }));
vi.mock("@polaris/auth", () => ({
    advancedProtectionEnrolled: async () => advanced,
    confirmAccountPassword: async () => true,
    // Single use, as better-auth strikes the code off the stored set.
    spendBackupCodeForSession: async (_auth: unknown, _headers: Headers, code: string) =>
        unspent.delete(code)
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        sessionState: {
            updateMany: async ({ data }: { data: { keyRecoveryAt: Date | null } }) => {
                recoveryAt = data.keyRecoveryAt;
                return { count: 1 };
            }
        }
    }
}));

const { spendBackupCodeForKeyAction, noteKeyAddedAction } =
    await import("@/app/oauth/security-key/actions");

beforeEach(() => {
    signedIn = true;
    owesKey = true;
    advanced = false;
    accountThrottled = false;
    addressThrottled = false;
    unspent = new Set(["fixt1-code1", "fixt2-code2"]);
    recoveryAt = null;
    rateKeys = [];
    audits = [];
});

describe("a backup code on the security-key screen", () => {
    it("opens the way to register a new key, and logs it", async () => {
        expect(await spendBackupCodeForKeyAction("  fixt1-code1 ")).toEqual({});
        expect(recoveryAt).toBeInstanceOf(Date);
        expect(audits[0]).toMatchObject({
            action: "account.signin.key-backup-code",
            sessionId: SESSION
        });
    });

    it("is good once", async () => {
        await spendBackupCodeForKeyAction("fixt1-code1");
        recoveryAt = null;
        expect(await spendBackupCodeForKeyAction("fixt1-code1")).toEqual({
            error: "securityKey.backup.invalid"
        });
        expect(recoveryAt).toBeNull();
    });

    it("refuses a wrong code without opening anything", async () => {
        expect(await spendBackupCodeForKeyAction("wrong-code")).toEqual({
            error: "securityKey.backup.invalid"
        });
        expect(recoveryAt).toBeNull();
        expect(audits).toEqual([]);
    });

    it("is throttled per account and per address before the code is checked", async () => {
        expect(rateKeys).toEqual([]);
        await spendBackupCodeForKeyAction("wrong-code");
        expect(rateKeys).toEqual([`key-backup:${USER}`, "key-backup-ip:203.0.113.9"]);

        accountThrottled = true;
        expect((await spendBackupCodeForKeyAction("fixt1-code1")).error).toBe(
            "errors.tooManyAttempts"
        );
        expect(unspent.has("fixt1-code1")).toBe(true);

        accountThrottled = false;
        addressThrottled = true;
        expect((await spendBackupCodeForKeyAction("fixt1-code1")).error).toBe(
            "errors.tooManyAttempts"
        );
        expect(unspent.has("fixt1-code1")).toBe(true);
    });

    it("is not accepted under advanced protection", async () => {
        advanced = true;
        expect(await spendBackupCodeForKeyAction("fixt1-code1")).toEqual({
            error: "securityKey.backup.unavailable"
        });
        expect(unspent.has("fixt1-code1")).toBe(true);
    });

    it("is not spent by a session that owes no key", async () => {
        owesKey = false;
        expect(await spendBackupCodeForKeyAction("fixt1-code1")).toEqual({
            error: "securityKey.backup.unavailable"
        });
        expect(unspent.has("fixt1-code1")).toBe(true);
    });

    it("needs a session and a code", async () => {
        expect(await spendBackupCodeForKeyAction("")).toEqual({
            error: "securityKey.backup.invalid"
        });
        expect(await spendBackupCodeForKeyAction(42)).toEqual({
            error: "securityKey.backup.invalid"
        });
        signedIn = false;
        expect(await spendBackupCodeForKeyAction("fixt1-code1")).toEqual({
            error: "securityKey.signedOut"
        });
    });

    it("closes the way once the new key is added", async () => {
        await spendBackupCodeForKeyAction("fixt1-code1");
        await noteKeyAddedAction();
        expect(recoveryAt).toBeNull();
    });
});
