/**
 * Number matching answered from a signed-in browser: only the right number with
 * the right PIN approves, a wrong pick denies, and an expired, replayed or
 * somebody else's request answers nothing. Guesses and prompts are rate limited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
const rows = new Map<string, Row>();
const limits = vi.hoisted(() => ({ spent: new Map<string, number>() }));

const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
        if (value && typeof value === "object") {
            if ("gt" in value) return (row[key] as Date) > (value as { gt: Date }).gt;
            if ("in" in value) return (value as { in: unknown[] }).in.includes(row[key]);
        }
        return row[key] === value;
    });
const found = (where: Record<string, unknown>) => [...rows.values()].filter((row) => matches(row, where));

vi.mock("@polaris/db", () => ({
    prisma: {
        signInApproval: {
            findFirst: async ({ where }: { where: Record<string, unknown> }) => found(where)[0] ?? null,
            findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null,
            updateMany: async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
                const hit = found(where);
                hit.forEach((row) => Object.assign(row, data));
                return { count: hit.length };
            },
            count: async ({ where }: { where: Record<string, unknown> }) => found(where).length
        }
    }
}));
vi.mock("@polaris/auth", () => ({
    noteSecondFactor: async () => undefined,
    getUserSecurity: async () => ({ hasPin: true }),
    verifyQuickPin: async (_auth: unknown, _user: string, pin: string) => pin === "1234",
    sessionMeetsKeyRequirement: async () => true
}));
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/device-grace", () => ({ newDeviceRefusal: async () => null }));
const notified = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: Record<string, unknown>) => {
        notified.push(input);
        return {};
    }
}));
vi.mock("@/lib/notification-service", () => ({ resolveCondition: async () => 0 }));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => null, clientUserAgent: async () => null }));
vi.mock("@/lib/ip-location", () => ({ locate: async () => null }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string, limit: number) => {
        const spent = (limits.spent.get(key) ?? 0) + 1;
        limits.spent.set(key, spent);
        return { ok: spent <= limit, retryAfterMs: 0 };
    }
}));

const { decideFromBrowser, askSignedInDevices, announceSignInRequest } = await import("@/lib/device-approval");
const { collectDeviceApproval, decideApproval } = await import("@/lib/mobile/sign-in-approval");
const { createHash } = await import("node:crypto");

const ID = "0190a3b2-0000-7000-8000-000000000001";
const me = { id: "u1", sessionId: "s1" };

function seed(over: Record<string, unknown> = {}) {
    rows.set(ID, {
        id: ID,
        userId: "u1",
        status: "pending",
        purpose: "portal-web",
        challengeHash: createHash("sha256").update("challenge").digest("hex"),
        matchNumber: 42,
        reason: null,
        approvedBy: null,
        expiresAt: new Date(Date.now() + 60_000),
        decidedAt: null,
        ...over
    });
}
const answer = (over: Partial<{ picked: number; pin: string; approve: boolean }> = {}, user = me) =>
    decideFromBrowser(user, { id: ID, approve: true, picked: 42, pin: "1234", ...over });
const collect = () => collectDeviceApproval("challenge", ID, "portal-web");

beforeEach(() => {
    rows.clear();
    limits.spent.clear();
    seed();
});

describe("approving from a signed-in browser", () => {
    it("approves with the number and the PIN, and is collected once", async () => {
        expect(await answer()).toEqual({ ok: true, outcome: "approved" });
        expect(await collect()).toEqual({ state: "approved", userId: "u1", approvedBy: "s1" });
        expect(await collect()).toEqual({ state: "expired" });
        expect(await answer()).toEqual({ ok: true, outcome: "gone" });
    });

    it("denies on a wrong number", async () => {
        expect(await answer({ picked: 17 })).toEqual({ ok: true, outcome: "mismatch" });
        expect(await collect()).toEqual({ state: "denied", reason: "mismatch" });
    });

    it("needs the PIN to approve, not to refuse", async () => {
        expect(await answer({ pin: "0000" })).toEqual({ ok: false, reason: "wrongPin" });
        expect(await answer({ approve: false, pin: "" })).toEqual({ ok: true, outcome: "denied" });
    });

    it("answers nothing for an expired request or somebody else's", async () => {
        expect(await answer({}, { id: "u2", sessionId: "s2" })).toEqual({ ok: true, outcome: "gone" });
        seed({ expiresAt: new Date(Date.now() - 1) });
        expect(await answer()).toEqual({ ok: true, outcome: "gone" });
        expect(await collect()).toEqual({ state: "expired" });
    });

    it("is not collected for another challenge or another purpose", async () => {
        await answer();
        expect(await collectDeviceApproval("other", ID, "portal-web")).toEqual({ state: "expired" });
        expect(await collectDeviceApproval("challenge", ID, "key-step")).toEqual({ state: "expired" });
    });

    it("keeps the phone app away from requests that had no password behind them", async () => {
        expect(await decideApproval("u1", ID, "approve", 42)).toBe("gone");
    });

    it("stops checking PINs and sending prompts past the limit", async () => {
        for (let attempt = 0; attempt < 5; attempt += 1) await answer({ pin: "0000" });
        expect(await answer()).toEqual({ ok: false, reason: "tooMany" });
        limits.spent.set("device-approval:user:u1", 10);
        expect(await askSignedInDevices({ userId: "u1", identifier: "c", purpose: "portal" })).toEqual({
            ok: false
        });
    });
});

describe("announcing a sign-in request", () => {
    it("pushes to the signed-in devices, again for every request", async () => {
        notified.length = 0;
        await announceSignInRequest("u1", "iPhone");
        expect(notified[0]).toMatchObject({
            event: "account.signin",
            href: "/account/sessions",
            remind: true,
            push: { requireInteraction: true }
        });
    });
});
