/**
 * The second factor every transfer asks for (`lib/transfer/second-factor.ts`):
 * refused outright with no factor to give, refused for a proof without one,
 * and a proof spent by the transfer it allowed so the next one asks again.
 * A move to your own account asks only when it takes something from others.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    methods: [] as { method: string; enabled: boolean; available: boolean }[],
    grant: null as { id: string; userId: string; expiresAt: Date } | null,
    grants: 0,
    org: null as { ownerId: string } | null,
    others: 0,
    subjects: new Map<string, { orgId: string | null; userId: string | null } | null>()
}));
const grantDelete = vi.fn(async () => ({ count: state.grants }));
const grantUpsert = vi.fn(async () => ({}));

vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/two-factor-delivery", () => ({
    describeTwoFactorMethods: async () => state.methods
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        stepUpGrant: {
            findUnique: async () => state.grant,
            deleteMany: grantDelete,
            upsert: grantUpsert
        },
        organization: { findUnique: async () => state.org },
        organizationMember: { count: async () => state.others }
    }
}));
vi.mock("@/lib/transfer/registry", () => ({
    adapterFor: () => ({ load: async (id: string) => state.subjects.get(id) ?? null })
}));

const guard = await import("@/lib/transfer/second-factor");
const me = { id: "user-me", sessionId: "session-me" };

beforeEach(() => {
    state.methods = [{ method: "totp", enabled: true, available: true }];
    state.grants = 0;
    state.grant = null;
    state.org = null;
    state.others = 0;
    state.subjects.clear();
    grantDelete.mockClear();
    grantUpsert.mockClear();
});

function proven(): Date {
    const expiresAt = new Date(Date.now() + 60_000);
    state.grant = { id: "grant-fixture", userId: "user-me", expiresAt };
    state.grants = 1;
    return expiresAt;
}

async function refusalOf(user: typeof me) {
    const answer = await guard.withTransferProof(user, async () => null);
    return "refused" in answer ? answer.refused : null;
}

describe("the proof a transfer spends", () => {
    it("blocks an account with no second factor, with the way to set one up", async () => {
        state.methods = [{ method: "totp", enabled: true, available: false }];
        expect(await refusalOf(me)).toEqual({
            error: "errors.noSecondFactor",
            code: "no-second-factor"
        });
        expect(grantDelete).not.toHaveBeenCalled();
    });

    it("asks for a fresh proof when this session has none", async () => {
        expect(await refusalOf(me)).toEqual({
            error: "errors.confirmFirst",
            code: "confirm-first",
            stepUp: true
        });
    });

    it("lets a proven transfer through and spends the proof", async () => {
        proven();
        expect(await refusalOf(me)).toBeNull();
        expect(grantDelete).toHaveBeenCalledWith({
            where: expect.objectContaining({
                userId: "user-me",
                sessionId: "session-me",
                purpose: "ownership-transfer",
                expiresAt: { gt: expect.any(Date) }
            })
        });
    });

    it("does not spend another account's proof", async () => {
        proven();
        state.grant = { ...state.grant!, userId: "user-other" };
        expect(await refusalOf(me)).toEqual(expect.objectContaining({ code: "confirm-first" }));
        expect(grantDelete).not.toHaveBeenCalled();
    });

    it("refuses when a concurrent transfer spent the proof first", async () => {
        proven();
        state.grants = 0;
        expect(await refusalOf(me)).toEqual(expect.objectContaining({ code: "confirm-first" }));
    });
});

describe("withTransferProof", () => {
    it("runs the move once proven and keeps the proof spent", async () => {
        proven();
        expect(await guard.withTransferProof(me, async () => "moved")).toEqual({ done: "moved" });
        expect(grantUpsert).not.toHaveBeenCalled();
    });

    it("does not run the move without a proof", async () => {
        const move = vi.fn(async () => "moved");
        expect(await guard.withTransferProof(me, move)).toEqual({
            refused: expect.objectContaining({ code: "confirm-first" })
        });
        expect(move).not.toHaveBeenCalled();
    });

    it("gives the proof back, for what was left of it, when the move throws", async () => {
        const expiresAt = proven();
        await expect(
            guard.withTransferProof(me, async () => Promise.reject(new Error("gone")))
        ).rejects.toThrow("gone");
        expect(grantUpsert).toHaveBeenCalledWith({
            where: {
                sessionId_purpose: { sessionId: "session-me", purpose: "ownership-transfer" }
            },
            create: {
                userId: "user-me",
                sessionId: "session-me",
                purpose: "ownership-transfer",
                expiresAt
            },
            update: {}
        });
    });

    it("gives the proof back when the move answers with a refusal", async () => {
        proven();
        const answer = await guard.withTransferProof(
            me,
            async () => ({ error: "left" }),
            (done) => Boolean(done.error)
        );
        expect(answer).toEqual({ done: { error: "left" } });
        expect(grantUpsert).toHaveBeenCalledTimes(1);
    });
});

describe("transferNeedsProof", () => {
    const actor = { id: "user-me", isAdmin: false };

    it("always asks for a transfer to somebody else or to an organization", async () => {
        expect(
            await guard.transferNeedsProof(actor, "project", ["p1"], { type: "user", userId: "u2" })
        ).toBe(true);
        expect(
            await guard.transferNeedsProof(actor, "project", ["p1"], { type: "org", orgId: "o1" })
        ).toBe(true);
    });

    it("lets something already yours, or in an organization only you are in, come to you in one click", async () => {
        state.subjects.set("mine", { orgId: null, userId: "user-me" });
        state.subjects.set("solo", { orgId: "org-solo", userId: null });
        state.org = { ownerId: "user-me" };
        expect(
            await guard.transferNeedsProof(actor, "project", ["mine", "solo"], { type: "self" })
        ).toBe(false);
    });

    it("asks when moving out of an organization other people are in, or one you do not own", async () => {
        state.subjects.set("shared", { orgId: "org-shared", userId: null });
        state.org = { ownerId: "user-me" };
        state.others = 2;
        expect(await guard.transferNeedsProof(actor, "project", ["shared"], { type: "self" })).toBe(
            true
        );
        state.others = 0;
        state.org = { ownerId: "someone-else" };
        expect(await guard.transferNeedsProof(actor, "project", ["shared"], { type: "self" })).toBe(
            true
        );
    });

    it("asks when the thing no longer loads", async () => {
        expect(await guard.transferNeedsProof(actor, "project", ["gone"], { type: "self" })).toBe(
            true
        );
    });
});
