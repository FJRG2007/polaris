/**
 * Signing in to the guest portal with an account of this Polaris: the refusals
 * (a wrong password, an unknown email, a banned or shut-down account, a missing
 * or wrong second step, too many tries) and the one thing that must not differ
 * between them - what a guest is told and how long it takes.
 */

import { describe, expect, it, vi } from "vitest";
import {
    ACCOUNT_ATTEMPTS,
    accountLimitKey,
    CHALLENGE_MS,
    makeChallenge,
    readChallenge,
    signInAccount,
    type AccountDeps,
    type AccountRow
} from "@/lib/router/portal/account-sign-in";

const NOW = Date.parse("2030-01-10T12:00:00Z");
const ref = { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" };
const ana: AccountRow = {
    id: "u1",
    name: "Ana Lopez",
    email: "ana@example.com",
    bannedAt: null,
    twoFactorEnabled: false
};

function deps(extra: Partial<AccountDeps> & { now?: () => number } = {}): AccountDeps {
    return {
        byEmail: async (email) => (email === ana.email ? ana : null),
        byId: async (id) => (id === ana.id ? ana : null),
        password: async (_id, password) => password === "right horse",
        burn: async () => undefined,
        closed: async () => false,
        totp: async (_id, code) => code === "123456",
        recovery: async (_id, code) => code === "abcde-fghij",
        allow: async () => true,
        secret: () => "a-test-secret",
        now: () => NOW,
        ...extra
    };
}

const first = (password = "right horse", email = "ana@example.com") =>
    ({ action: "account", email, password }) as const;

describe("the password step", () => {
    it("lets in an account whose password is right and has no second factor", async () => {
        expect(await signInAccount(first(), ref, deps())).toEqual({
            kind: "in",
            user: { id: "u1", name: "Ana Lopez", email: "ana@example.com" }
        });
    });

    it("refuses a wrong password, an unknown email and a passwordless account alike", async () => {
        const wrong = await signInAccount(first("nope"), ref, deps());
        const unknown = await signInAccount(first("right horse", "who@example.com"), ref, deps());
        const none = await signInAccount(first(), ref, deps({ password: async () => false }));
        expect(wrong).toEqual({ kind: "refused" });
        expect(unknown).toEqual(wrong);
        expect(none).toEqual(wrong);
    });

    it("spends the work of a password check on an email nobody has", async () => {
        const burn = vi.fn(async () => undefined);
        await signInAccount(first("x", "who@example.com"), ref, deps({ burn }));
        expect(burn).toHaveBeenCalledWith("x");
    });

    it("refuses a banned account and a shut-down one with the same answer, only after the password", async () => {
        const banned = await signInAccount(
            first(),
            ref,
            deps({ byEmail: async () => ({ ...ana, bannedAt: new Date(NOW) }) })
        );
        const closed = await signInAccount(first(), ref, deps({ closed: async () => true }));
        expect(banned).toEqual({ kind: "refused" });
        expect(closed).toEqual({ kind: "refused" });
        const closedCheck = vi.fn(async () => true);
        await signInAccount(first("nope"), ref, deps({ closed: closedCheck }));
        expect(closedCheck).not.toHaveBeenCalled();
    });

    it("asks for a second step when the account has a second factor, and does not let in", async () => {
        const outcome = await signInAccount(
            first(),
            ref,
            deps({ byEmail: async () => ({ ...ana, twoFactorEnabled: true }) })
        );
        expect(outcome.kind).toBe("code");
    });

    it("counts every attempt against the account, known or not, before looking it up", async () => {
        const seen: string[] = [];
        const lookup = vi.fn(async () => null);
        const outcome = await signInAccount(
            first("x", "who@example.com"),
            ref,
            deps({
                byEmail: lookup,
                allow: async (key, limit, windowMs) => {
                    seen.push(`${key}|${limit}|${windowMs}`);
                    return false;
                }
            })
        );
        expect(outcome).toEqual({ kind: "limited" });
        expect(lookup).not.toHaveBeenCalled();
        expect(seen).toEqual([
            `${accountLimitKey("who@example.com")}|${ACCOUNT_ATTEMPTS.limit}|${ACCOUNT_ATTEMPTS.windowMs}`
        ]);
    });

    it("keeps the email out of the limiter's key", () => {
        expect(accountLimitKey("ana@example.com")).not.toContain("ana");
    });
});

describe("the second step", () => {
    const armed = deps({ byEmail: async () => ({ ...ana, twoFactorEnabled: true }) });
    const challenge = async (via: AccountDeps = armed) => {
        const outcome = await signInAccount(first(), ref, via);
        if (outcome.kind !== "code") throw new Error("no challenge");
        return outcome.challenge;
    };
    const second = (code: string, token: string) =>
        ({ action: "account-code", challenge: token, code }) as const;

    it("lets in a right authenticator code", async () => {
        const outcome = await signInAccount(second("123456", await challenge()), ref, armed);
        expect(outcome).toMatchObject({ kind: "in", user: { id: "u1" } });
    });

    it("lets in a recovery code, and only through the recovery check", async () => {
        const recovery = vi.fn(async () => true);
        const totp = vi.fn(async () => false);
        const outcome = await signInAccount(
            second("abcde-fghij", await challenge()),
            ref,
            deps({ ...armed, recovery, totp })
        );
        expect(outcome.kind).toBe("in");
        expect(recovery).toHaveBeenCalledWith("u1", "abcde-fghij");
        expect(totp).not.toHaveBeenCalled();
    });

    it("answers a wrong code of either kind as a wrong code, not as a refusal", async () => {
        const token = await challenge();
        expect(await signInAccount(second("000000", token), ref, armed)).toEqual({
            kind: "badCode"
        });
        expect(await signInAccount(second("zzzzz-zzzzz", token), ref, armed)).toEqual({
            kind: "badCode"
        });
    });

    it("refuses without a challenge, a forged one, one for another network and an old one", async () => {
        const token = await challenge();
        const refused = { kind: "refused" };
        expect(await signInAccount(second("123456", ""), ref, armed)).toEqual(refused);
        expect(await signInAccount(second("123456", `${token}x`), ref, armed)).toEqual(refused);
        expect(await signInAccount(second("123456", token), { ...ref, n: "other" }, armed)).toEqual(
            refused
        );
        const late = deps({ ...armed, now: () => NOW + CHALLENGE_MS + 1 });
        expect(await signInAccount(second("123456", token), ref, late)).toEqual(refused);
        const [id, expires] = token.split(".");
        expect(
            await signInAccount(second("123456", `u2.${expires}.${token.split(".")[2]}`), ref, armed)
        ).toEqual(refused);
        expect(id).toBe("u1");
    });

    it("signs the challenge with the instance's secret", () => {
        const token = makeChallenge(deps(), "u1", ref);
        expect(readChallenge(deps(), token, ref)).toBe("u1");
        expect(readChallenge(deps({ secret: () => "another" }), token, ref)).toBeNull();
    });

    it("refuses an account banned or shut down since the password step", async () => {
        const token = await challenge();
        const gone = deps({ byId: async () => ({ ...ana, bannedAt: new Date(NOW) }) });
        expect(await signInAccount(second("123456", token), ref, gone)).toEqual({ kind: "refused" });
        const closed = deps({ ...armed, closed: async () => true });
        expect(await signInAccount(second("123456", token), ref, closed)).toEqual({
            kind: "refused"
        });
    });

    it("is limited per account, so a guessed code runs out of tries", async () => {
        const token = await challenge();
        const outcome = await signInAccount(
            second("123456", token),
            ref,
            deps({ ...armed, allow: async () => false })
        );
        expect(outcome).toEqual({ kind: "limited" });
    });
});
