/**
 * The relay's questions to the web app (`lib/remote-support`): the ticket each
 * end dials with, who it lets in, what an event records, and which held
 * sessions must close. The database is a small in-memory stand-in.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const HELPER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a50";
const HELPED = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51";
const STRANGER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a52";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
    sessions: new Map<string, Row>(),
    codes: new Map<string, Row>(),
    spent: new Set<string>(),
    banned: new Set<string>(),
    audits: [] as Row[]
}));

function matches(row: Row, where: Row): boolean {
    for (const [key, value] of Object.entries(where)) {
        if (value && typeof value === "object" && "in" in (value as Row)) {
            if (!(value as { in: unknown[] }).in.includes(row[key])) return false;
        } else if (value && typeof value === "object" && "lte" in (value as Row)) {
            if (!row[key] || (row[key] as Date) > (value as { lte: Date }).lte) return false;
        } else if ((row[key] ?? null) !== value) return false;
    }
    return true;
}

vi.mock("@polaris/db", () => ({
    prisma: {
        rateLimitCounter: {
            create: vi.fn(async ({ data }: { data: { key: string } }) => {
                if (state.spent.has(data.key))
                    throw Object.assign(new Error("unique"), { code: "P2002" });
                state.spent.add(data.key);
                return data;
            })
        },
        supportSession: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const row = state.sessions.get(where.id);
                if (!row) return null;
                const code =
                    [...state.codes.values()].find((one) => one.sessionId === where.id) ?? null;
                return { ...row, code };
            }),
            findMany: vi.fn(async ({ where }: { where: Row }) =>
                [...state.sessions.values()].filter((row) => matches(row, where))
            ),
            updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                let count = 0;
                for (const row of state.sessions.values()) {
                    if (!matches(row, where)) continue;
                    Object.assign(row, data);
                    count += 1;
                }
                return { count };
            })
        },
        supportCode: {
            updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                let count = 0;
                for (const row of state.codes.values()) {
                    if (!matches(row, where)) continue;
                    Object.assign(row, data);
                    count += 1;
                }
                return { count };
            })
        }
    }
}));
vi.mock("@/lib/terminal-sessions", () => ({
    endedTerminalAccounts: vi.fn(async (ids: string[]) => ids.filter((id) => state.banned.has(id)))
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: vi.fn(async (event: Row) => void state.audits.push(event))
}));

import * as ticket from "@/lib/remote-support/ticket";
import * as service from "@/lib/remote-support/relay-service";

const SECRET = "test-auth-secret-0123456789abcdef";

function liveSession(extra: Row = {}): Row {
    return {
        id: SESSION,
        helperId: HELPER,
        hostUserId: HELPED,
        outcome: "waiting",
        endedAt: null,
        orgId: null,
        createdAt: new Date(),
        ...extra
    };
}

beforeEach(() => {
    process.env.POLARIS_AUTH_SECRET = SECRET;
    state.sessions.clear();
    state.codes.clear();
    state.spent.clear();
    state.banned.clear();
    state.audits.length = 0;
    state.sessions.set(SESSION, liveSession());
    state.codes.set("code", {
        id: "code",
        sessionId: SESSION,
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
        revokedAt: null
    });
});

describe("support ticket", () => {
    it("round-trips its claims and refuses a forged, foreign or expired one", () => {
        const token = ticket.signSupportTicket(
            { sid: SESSION, uid: HELPER, role: "viewer" },
            SECRET,
            1_000
        );
        expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
        expect(ticket.readSupportTicket(token, SECRET, 2_000)).toMatchObject({
            sid: SESSION,
            uid: HELPER,
            role: "viewer"
        });
        expect(ticket.readSupportTicket(token, "another-secret", 2_000)).toBeNull();
        expect(
            ticket.readSupportTicket(token, SECRET, 1_000 + ticket.SUPPORT_TICKET_MS)
        ).toBeNull();
        const [body, mac] = token.split(".");
        const tampered = Buffer.from(
            JSON.stringify({
                ...JSON.parse(Buffer.from(body!, "base64url").toString()),
                role: "host"
            })
        ).toString("base64url");
        expect(ticket.readSupportTicket(`${tampered}.${mac}`, SECRET, 2_000)).toBeNull();
        expect(ticket.readSupportTicket(`${token}.x`, SECRET, 2_000)).toBeNull();
        expect(ticket.readSupportTicket("x".repeat(2_000), SECRET, 2_000)).toBeNull();
    });

    it("mints for the relay's path and hashes a rendezvous under a key", () => {
        const minted = ticket.mintSupportTicket({ sid: SESSION, uid: HELPED, role: "host" });
        expect(minted.path).toBe("/api/deploy/ws/support");
        expect(ticket.hashSupportRendezvous("1234")).toBe(ticket.hashSupportRendezvous("1234"));
        expect(ticket.hashSupportRendezvous("1234")).not.toBe(ticket.hashSupportRendezvous("1235"));
        expect(ticket.hashSupportRendezvous("1234")).not.toContain("1234");
    });
});

describe("support admission", () => {
    const admit = (uid: string, role: "host" | "viewer", tokenRole = role) =>
        service.admitSupportSocket({
            token: ticket.signSupportTicket({ sid: SESSION, uid, role: tokenRole }, SECRET),
            role
        });

    it("lets each end in once, on its own role", async () => {
        const token = ticket.signSupportTicket(
            { sid: SESSION, uid: HELPER, role: "viewer" },
            SECRET
        );
        expect(await service.admitSupportSocket({ token, role: "viewer" })).toEqual({
            sessionId: SESSION,
            role: "viewer",
            userId: HELPER
        });
        expect(state.sessions.get(SESSION)!.viewerJoinedAt).toBeInstanceOf(Date);
        // Spent: the same ticket a second time, on any node, is refused.
        expect(await service.admitSupportSocket({ token, role: "viewer" })).toBeNull();
        expect(await admit(HELPED, "host")).toMatchObject({ role: "host", userId: HELPED });
    });

    it("refuses a ticket for the other role, a person who is not on the session, and a banned account", async () => {
        expect(await admit(HELPER, "host", "viewer")).toBeNull();
        expect(await admit(STRANGER, "viewer")).toBeNull();
        expect(await admit(HELPED, "viewer")).toBeNull();
        state.banned.add(HELPER);
        expect(await admit(HELPER, "viewer")).toBeNull();
    });

    it("refuses an ended session and expires one whose code ran out unused", async () => {
        state.codes.get("code")!.expiresAt = new Date(Date.now() - 1);
        expect(await admit(HELPER, "viewer")).toBeNull();
        expect(state.sessions.get(SESSION)).toMatchObject({ outcome: "expired" });
        expect(await admit(HELPED, "host")).toBeNull();
    });

    it("expires a session the relay never reported the end of", async () => {
        state.sessions.get(SESSION)!.createdAt = new Date(
            Date.now() - service.SUPPORT_SESSION_MAX_MS - 1
        );
        state.codes.get("code")!.consumedAt = new Date();
        expect(await admit(HELPER, "viewer")).toBeNull();
        expect(state.sessions.get(SESSION)).toMatchObject({ outcome: "expired" });
    });

    it("refuses everything when the auth secret is missing", async () => {
        const token = ticket.signSupportTicket(
            { sid: SESSION, uid: HELPER, role: "viewer" },
            SECRET
        );
        process.env.POLARIS_AUTH_SECRET = "";
        expect(await service.admitSupportSocket({ token, role: "viewer" })).toBeNull();
    });
});

describe("support events", () => {
    it("spends the code on pairing, connects on Allow and ends with bytes, audited", async () => {
        await service.recordSupportEvent({
            event: "paired",
            sessionId: SESSION,
            hostName: "Front desk"
        });
        expect(state.codes.get("code")!.consumedAt).toBeInstanceOf(Date);
        expect(state.sessions.get(SESSION)).toMatchObject({
            outcome: "joined",
            hostName: "Front desk"
        });
        await service.recordSupportEvent({
            event: "consent",
            sessionId: SESSION,
            decision: "allow",
            mode: "view"
        });
        expect(state.sessions.get(SESSION)).toMatchObject({ outcome: "connected", mode: "view" });
        await service.recordSupportEvent({
            event: "ended",
            sessionId: SESSION,
            reason: "stopped",
            bytesIn: 10,
            bytesOut: 2
        });
        expect(state.sessions.get(SESSION)).toMatchObject({
            outcome: "ended",
            reason: "stopped",
            bytesIn: 10n,
            bytesOut: 2n
        });
        expect(state.audits.map((audit) => audit.action)).toEqual([
            "remote-desktops.support.allowed",
            "remote-desktops.support.ended"
        ]);
        // A late event never reopens it.
        await service.recordSupportEvent({
            event: "consent",
            sessionId: SESSION,
            decision: "allow",
            mode: "control"
        });
        expect(state.sessions.get(SESSION)).toMatchObject({ outcome: "ended", mode: "view" });
    });

    it("records a denial as the end of the session", async () => {
        await service.recordSupportEvent({
            event: "consent",
            sessionId: SESSION,
            decision: "deny",
            mode: "view"
        });
        expect(state.sessions.get(SESSION)).toMatchObject({ outcome: "denied", reason: "denied" });
        expect(state.sessions.get(SESSION)!.endedAt).toBeInstanceOf(Date);
    });

    it("names the held sessions that ended here or whose account was banned", async () => {
        const other = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";
        state.sessions.set(other, liveSession({ id: other }));
        const gone = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
        expect(
            await service.endedSupportSessions([
                { sessionId: SESSION, userIds: [HELPER] },
                { sessionId: gone, userIds: [] }
            ])
        ).toEqual([gone]);
        state.banned.add(HELPED);
        expect(
            await service.endedSupportSessions([
                { sessionId: SESSION, userIds: [HELPER] },
                { sessionId: other, userIds: [HELPED, HELPER] }
            ])
        ).toEqual([other]);
    });
});
