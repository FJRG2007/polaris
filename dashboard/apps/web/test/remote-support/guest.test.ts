/**
 * Somebody with no account being helped: the invite says who is asking only
 * with its own tag, a guest can only take the helped end of a helper's code,
 * once, and their key opens that one session and nothing else.
 */

import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isSupportGuestId, newSupportGuestId } from "@polaris/core/support-protocol";

const HELPER = "0190b9f6-0000-7000-8000-000000000001";
const SESSION = "0190b9f6-0000-7000-8000-0000000000b1";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
    on: true,
    limited: false,
    full: "",
    session: {} as Row,
    code: {} as Row,
    audits: [] as Row[]
}));

const tag = (value: string) => createHash("sha256").update(value).digest("base64url");

vi.mock("@polaris/app-host", () => ({
    host: {
        session: { sessionCan: vi.fn(async () => true) },
        settingStore: { getSetting: vi.fn(async () => (state.on ? null : "off")) },
        rateLimitService: {
            rateLimit: vi.fn(async (key: string) => ({
                ok: !state.limited && key !== state.full,
                retryAfterMs: 0
            }))
        },
        requestContext: { clientIp: vi.fn(async () => "203.0.113.7") },
        remoteDesktopsHost: {
            mintSupportTicket: vi.fn(async (claims: Row) => ({
                token: `ticket:${claims.role}:${claims.uid}`,
                path: "/api/deploy/ws/support",
                expiresAt: 1
            })),
            hashSupportRendezvous: vi.fn(async (value: string) =>
                createHash("sha256").update(value).digest("base64url")
            )
        },
        auditService: { recordAudit: vi.fn(async (event: Row) => void state.audits.push(event)) }
    }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        supportCode: {
            findUnique: vi.fn(async ({ where }: { where: Row }) =>
                where.sessionId === state.code.sessionId ||
                where.rendezvousHash === state.code.rendezvousHash
                    ? { ...state.code, session: state.session }
                    : null
            ),
            updateMany: vi.fn(async () => {
                if (state.code.consumedAt || state.code.revokedAt) return { count: 0 };
                state.code.attempts = (state.code.attempts as number) + 1;
                return { count: (state.code.attempts as number) <= 5 ? 1 : 0 };
            })
        },
        supportSession: {
            findUnique: vi.fn(async () => state.session),
            updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                if ("hostUserId" in where && state.session.hostUserId !== null) return { count: 0 };
                if (state.session.endedAt) return { count: 0 };
                Object.assign(state.session, data);
                return { count: 1 };
            })
        },
        user: { findUnique: vi.fn(async () => ({ name: "Ada", bannedAt: null })) }
    }
}));

const support = await import("../../../remote-desktops/src/lib/support");

beforeEach(() => {
    state.on = true;
    state.limited = false;
    state.full = "";
    state.audits = [];
    state.session = { id: SESSION, helperId: HELPER, hostUserId: null, endedAt: null };
    state.code = {
        id: "c",
        sessionId: SESSION,
        rendezvousHash: tag("1234"),
        issuerRole: "viewer",
        issuerId: HELPER,
        attempts: 0,
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
        revokedAt: null
    };
});

const invite = () => `${SESSION}.${tag(`invite:${SESSION}`)}`;

describe("guest ids", () => {
    it("are told apart from account ids", () => {
        expect(isSupportGuestId(newSupportGuestId())).toBe(true);
        expect(isSupportGuestId(HELPER)).toBe(false);
    });
});

describe("the invite", () => {
    it("names the helper only for the tag this server made", async () => {
        expect(await support.supportInvite(invite())).toMatchObject({ helperName: "Ada" });
        expect(await support.supportInvite(`${SESSION}.${tag("forged")}`)).toBeNull();
    });

    it("says nothing once the code is spent, revoked, expired, taken or support is off", async () => {
        state.code.consumedAt = new Date();
        expect(await support.supportInvite(invite())).toBeNull();
        state.code.consumedAt = null;
        state.code.expiresAt = new Date(0);
        expect(await support.supportInvite(invite())).toBeNull();
        state.code.expiresAt = new Date(Date.now() + 60_000);
        state.session.hostUserId = newSupportGuestId();
        expect(await support.supportInvite(invite())).toBeNull();
        state.on = false;
        expect(await support.supportInvite(invite())).toBeNull();
    });
});

describe("redeeming with no account", () => {
    it("takes the helped end once, audited, with a key for that session", async () => {
        const session = await support.redeemSupportCodeAsGuest("1234");
        expect(session.ticket.token).toMatch(/^ticket:host:/);
        expect(isSupportGuestId(state.session.hostUserId as string)).toBe(true);
        expect(state.audits[0]).toMatchObject({ actorId: HELPER, metadata: { guest: true } });
        await expect(support.redeemSupportCodeAsGuest("1234")).rejects.toThrow();
        await expect(support.guestSupportHelper(SESSION, session.guestKey)).resolves.toMatchObject({
            name: "Ada"
        });
        await expect(support.guestSupportHelper(SESSION, tag("other"))).rejects.toThrow();
        await support.endGuestSupportSession(SESSION, session.guestKey);
        expect(state.session.endedAt).toBeInstanceOf(Date);
        await expect(support.endGuestSupportSession(SESSION, session.guestKey)).rejects.toThrow();
    });

    it("never takes a code the helped computer showed, which would let a guest watch", async () => {
        state.code.issuerRole = "host";
        await expect(support.redeemSupportCodeAsGuest("1234")).rejects.toThrow();
        expect(state.session.hostUserId).toBeNull();
    });

    it("lets in the helper's invite when tries at codes used up the instance's limit", async () => {
        state.full = "remote-support.guest:all";
        await expect(support.redeemSupportCodeAsGuest("1234")).rejects.toThrow();
        const forged = `${SESSION}.${tag("forged")}`;
        await expect(support.redeemSupportCodeAsGuest("1234", forged)).rejects.toThrow();
        expect(state.session.hostUserId).toBeNull();
        await expect(support.redeemSupportCodeAsGuest("1234", invite())).resolves.toMatchObject({
            sessionId: SESSION
        });
    });

    it("never opens another session's code with an invite", async () => {
        const other = "0190b9f6-0000-7000-8000-0000000000b2";
        const own = `${other}.${tag(`invite:${other}`)}`;
        await expect(support.redeemSupportCodeAsGuest("1234", own)).rejects.toThrow();
        expect(state.session.hostUserId).toBeNull();
        expect(state.code.attempts).toBe(0);
    });

    it("is refused when limited or switched off", async () => {
        state.limited = true;
        await expect(support.redeemSupportCodeAsGuest("1234")).rejects.toThrow();
        state.limited = false;
        state.on = false;
        await expect(support.redeemSupportCodeAsGuest("1234")).rejects.toThrow();
    });
});
