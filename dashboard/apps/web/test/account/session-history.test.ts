import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    auditLog: { groupBy: vi.fn(), findMany: vi.fn() },
    session: { findMany: vi.fn() },
    apiKey: { findMany: vi.fn() },
    extensionSession: { findMany: vi.fn() },
    endedSession: { findMany: vi.fn() }
}));
vi.mock("@polaris/db", () => ({ prisma: db }));

const { decodeEndedCursor, listEndedSessions, ENDED_PAGE_SIZE } =
    await import("@/lib/session-history");
const { auditLook } = await import("@/lib/audit-look");

const USER = "00000000-0000-4000-8000-000000000001";
const LIVE = "00000000-0000-4000-8000-00000000000a";
const GONE = "00000000-0000-4000-8000-00000000000b";
const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 10, minute));

beforeEach(() => {
    vi.clearAllMocks();
    db.session.findMany.mockResolvedValue([]);
    db.apiKey.findMany.mockResolvedValue([]);
    db.extensionSession.findMany.mockResolvedValue([]);
    db.endedSession.findMany.mockResolvedValue([]);
    db.auditLog.findMany.mockResolvedValue([]);
    db.auditLog.groupBy.mockResolvedValue([]);
});

function sessions(...ids: string[]) {
    db.auditLog.groupBy
        .mockResolvedValueOnce(
            ids.map((sessionId, index) => ({ sessionId, _max: { at: at(30 - index) } }))
        )
        .mockResolvedValueOnce(
            ids.map((sessionId) => ({ sessionId, _count: { _all: 4 }, _min: { at: at(0) } }))
        );
}

const entry = (action: string, over: Record<string, unknown> = {}) => ({
    action,
    at: at(31),
    targetType: "session",
    targetId: GONE,
    sessionId: GONE,
    metadata: null,
    ...over
});

describe("recently ended sessions", () => {
    it("is scoped to the account and leaves out what is still signed in", async () => {
        db.session.findMany.mockResolvedValueOnce([{ id: LIVE }]).mockResolvedValue([]);
        await listEndedSessions(USER, null, at(59));
        const grouped = db.auditLog.groupBy.mock.calls[0]![0];
        expect(grouped.where.actorId).toBe(USER);
        expect(grouped.where.sessionId.notIn).toEqual([LIVE]);
        expect(grouped.take).toBe(ENDED_PAGE_SIZE + 1);
    });

    it("describes one that signed itself out from its sign-in entry", async () => {
        sessions(GONE);
        db.auditLog.findMany
            .mockResolvedValueOnce([
                {
                    sessionId: GONE,
                    at: at(1),
                    metadata: JSON.stringify({
                        method: "password",
                        device: "Firefox on Linux",
                        country: "ES"
                    })
                }
            ])
            .mockResolvedValueOnce([entry("account.session.signed-out")]);
        const page = await listEndedSessions(USER, null, at(59));
        expect(page.next).toBeNull();
        expect(page.items[0]).toMatchObject({
            device: "Firefox on Linux",
            country: "ES",
            how: "signedOut",
            actions: 4,
            startedAt: at(1).toISOString(),
            endedAt: at(31).toISOString()
        });
    });

    it("names one ended from elsewhere, alone or with others", async () => {
        const other = "00000000-0000-4000-8000-00000000000c";
        sessions(GONE, other);
        db.auditLog.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
            entry("account.session.revoked", { sessionId: LIVE }),
            entry("account.session.revoked-others", {
                sessionId: LIVE,
                targetType: null,
                targetId: null,
                metadata: JSON.stringify({ count: 1, sessions: [other] })
            })
        ]);
        const page = await listEndedSessions(USER, null, at(59));
        expect(page.items.map((item) => item.how)).toEqual(["revoked", "revokedOthers"]);
    });

    it("falls back to the kept reason, and guesses nothing without one", async () => {
        const other = "00000000-0000-4000-8000-00000000000c";
        sessions(GONE, other);
        db.endedSession.findMany.mockResolvedValue([
            { sessionId: GONE, reason: "banned", endedAt: at(32) }
        ]);
        const page = await listEndedSessions(USER, null, at(59));
        expect(page.items[0]).toMatchObject({ how: "banned", device: null, signIn: null });
        expect(page.items[1]).toMatchObject({ how: "unknown", endedAt: null });
    });

    it("pages by last activity", async () => {
        const ids = Array.from(
            { length: ENDED_PAGE_SIZE + 1 },
            (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`
        );
        sessions(...ids);
        const page = await listEndedSessions(USER, null, at(59));
        expect(page.items).toHaveLength(ENDED_PAGE_SIZE);
        const cursor = decodeEndedCursor(page.next!)!;
        expect(cursor.id).toBe(ids[ENDED_PAGE_SIZE - 1]);
        await listEndedSessions(USER, cursor, at(59));
        expect(db.auditLog.groupBy.mock.calls.at(-1)![0].having.OR).toHaveLength(2);
    });

    it("refuses a cursor that is not one", () => {
        expect(decodeEndedCursor("nonsense")).toBeNull();
    });
});

describe("how an entry is drawn", () => {
    it("colors what is about who can get in", () => {
        expect(auditLook("account.session.compromised").tone).toBe("danger");
        expect(auditLook("account.signin.blocked").tone).toBe("danger");
        expect(auditLook("account.signin", '{"newDevice":"second-step"}').kind).toBe("newDevice");
        expect(auditLook("account.session.revoked").tone).toBe("warning");
        expect(auditLook("drive.file.uploaded")).toEqual({ kind: "files", tone: "neutral" });
    });
});
