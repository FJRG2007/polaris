/**
 * "Send it to my devices" on a sign-in code.
 *
 * Pinned: the answer is the same whether or not the address has an account, the
 * limits count what was typed, only a real account is notified, and an approval
 * of a sent code needs the number the asking screen shows.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "11111111-1111-1111-1111-111111111111";
const PHONE = "33333333-3333-3333-3333-333333333333";
const KNOWN = "somebody@example.com";

interface Approval {
    id: string;
    userId: string;
    challengeHash: string;
    purpose: string;
    status: string;
    reason: string | null;
    matchNumber: number;
    place: string | null;
    expiresAt: Date;
}

let approvals: Approval[] = [];
let code: Record<string, unknown>;
let limits: Record<string, number> = {};
let notices: Record<string, unknown>[] = [];
let audits: string[] = [];
let decisions: boolean[] = [];

type Where = Record<string, unknown>;

function matches(row: Approval, where: Where): boolean {
    return Object.entries(where).every(([key, wanted]) => {
        const value = row[key as keyof Approval];
        if (wanted && typeof wanted === "object") {
            const rule = wanted as { gt?: Date; in?: unknown[]; not?: unknown };
            if (rule.gt) return value instanceof Date && value > rule.gt;
            if (rule.in) return rule.in.includes(value);
            return value !== rule.not;
        }
        return value === wanted;
    });
}

vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set() {} }) }));

vi.mock("@polaris/db", () => ({
    prisma: {
        deviceCode: { findUnique: async () => code, update: async () => undefined },
        user: {
            findUnique: async ({ where }: { where: { email: string } }) =>
                where.email === KNOWN ? { id: OWNER } : null
        },
        userEmail: { findFirst: async () => null },
        signInApproval: {
            findMany: async ({ where }: { where: Where }) => approvals.filter((row) => matches(row, where)),
            findFirst: async ({ where }: { where: Where }) => approvals.find((row) => matches(row, where)) ?? null,
            count: async () => 0,
            create: async ({ data }: { data: Omit<Approval, "id" | "status" | "reason"> }) => {
                const row = { ...data, id: `approval-${approvals.length}`, status: "pending", reason: null };
                approvals.push(row);
                return { id: row.id };
            },
            updateMany: async ({ where, data }: { where: Where; data: Partial<Approval> }) => {
                const found = approvals.filter((row) => matches(row, where));
                for (const row of found) Object.assign(row, data);
                return { count: found.length };
            }
        }
    }
}));

vi.mock("@polaris/auth", () => ({
    claimDeviceCode: async () => true,
    decideDeviceCode: async (_auth: unknown, _code: string, approve: boolean) => {
        decisions.push(approve);
        return {};
    },
    getUserSecurity: async () => ({ hasPin: true }),
    verifyQuickPin: async () => true,
    noteSignInAuthorizer: async () => undefined
}));

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string, limit: number) => {
        limits[key] = (limits[key] ?? 0) + 1;
        return { ok: limits[key] <= limit, retryAfterMs: 1000 };
    }
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: { action: string }) => {
        audits.push(event.action);
    }
}));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: Record<string, unknown>) => {
        notices.push(input);
        return { inapp: "sent" };
    }
}));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));
vi.mock("@/lib/notification-service", () => ({ resolveCondition: async () => 0 }));
vi.mock("@/lib/device-approval", () => ({ approximatePlace: async () => "Madrid, Spain" }));
vi.mock("@/lib/ip-location", () => ({ locate: async () => ({ countryCode: "ES" }) }));
vi.mock("@/lib/instance-security", () => ({ owesPhishingResistantSignIn: async () => false }));
vi.mock("@/lib/chat/spam-restriction", () => ({
    spamRestrictionFor: async () => null,
    restrictionHoursLeft: () => 0
}));
vi.mock("@/lib/chat/e2ee/flag", () => ({ sealedChatServed: async () => false }));
vi.mock("@/lib/session-device", () => ({ sessionDeviceLabels: async () => new Map() }));
vi.mock("@/lib/domain-service", () => ({ appBaseUrl: async () => "https://polaris.example.com" }));

const { sendCodeToDevices } = await import("../../src/lib/device-code-notify");
const { decideSignInCode, describeSignInCode } = await import("../../src/lib/qr-sign-in-service");

const send = (email: string) =>
    sendCodeToDevices({ deviceCode: "device-secret", target: { email }, ip: "203.0.113.9" });

/** Send to the real account and wait for the delivery that runs after the answer. */
async function sent(): Promise<number> {
    const result = await send(KNOWN);
    if (!result.ok) throw new Error(result.reason);
    await vi.waitFor(() => expect(audits).toContain("account.signin.code-sent"));
    return result.matchNumber;
}

beforeEach(() => {
    approvals = [];
    limits = {};
    notices = [];
    audits = [];
    decisions = [];
    code = {
        userCode: "ABCD1234",
        userId: null,
        status: "pending",
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        requestIp: "203.0.113.9",
        requestUserAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140",
        requestUserAgentBrands: null,
        requestUserAgentPlatform: null,
        requestHost: "polaris.example.com"
    };
});

describe("sending a code to an account's devices", () => {
    it("answers the same for an address with no account, and tells nobody", async () => {
        const unknown = await send("nobody@example.com");
        expect(unknown).toEqual({ ok: true, matchNumber: expect.any(Number) });
        await Promise.resolve();
        expect(notices).toEqual([]);
        expect(approvals).toEqual([]);
    });

    it("notifies the account with a link to the code's own screen", async () => {
        await sent();
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ userId: OWNER, href: "/account/scan?code=ABCD1234" });
        expect(notices[0]!.push).toBeTruthy();
    });

    it("limits what was typed, alike for a real and an unknown address", async () => {
        for (const email of [KNOWN, "nobody@example.com"]) {
            limits = {};
            for (let index = 0; index < 5; index += 1) expect((await send(email)).ok).toBe(true);
            expect(await send(email)).toEqual({ ok: false, reason: "tooMany" });
        }
    });

    it("has one answer for a code that ran out", async () => {
        code.expiresAt = new Date(Date.now() - 1);
        expect(await send(KNOWN)).toEqual({ ok: false, reason: "expired" });
    });
});

describe("answering a sent code", () => {
    const answer = (picked?: number) =>
        decideSignInCode(OWNER, PHONE, {
            userCode: "ABCD1234",
            approve: true,
            pin: "1234",
            ...(picked === undefined ? {} : { picked })
        });

    it("offers three numbers, one of them the screen's, and the place", async () => {
        const number = await sent();
        const request = await describeSignInCode("ABCD1234", OWNER);
        expect(request?.choices).toHaveLength(3);
        expect(request?.choices).toContain(number);
        expect(request?.place).toBe("Madrid, Spain");
    });

    it("approves with the right number", async () => {
        const number = await sent();
        expect(await answer(number)).toEqual({});
        expect(decisions).toEqual([true]);
        expect(approvals[0]!.status).toBe("used");
    });

    it("decides nothing without a number", async () => {
        await sent();
        expect(await answer()).toEqual({ error: "refusals.qrSignIn.pickNumber" });
        expect(decisions).toEqual([]);
    });

    it("refuses the sign-in on a wrong number", async () => {
        const number = await sent();
        const result = await answer(number === 99 ? 10 : number + 1);
        expect(result).toEqual({ error: "refusals.qrSignIn.wrongNumber", ended: true });
        expect(decisions).toEqual([false]);
        expect(approvals[0]).toMatchObject({ status: "denied", reason: "mismatch" });
        expect(audits).toContain("account.signin.code-mismatch");
    });
});
