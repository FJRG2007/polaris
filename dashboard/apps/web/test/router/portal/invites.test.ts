/**
 * Inviting people to a guest network: who may be named, the window that is
 * stored, what a revoke takes back and what the list says of each invitation.
 * The database and the router are in memory.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { inviteSchema } from "@/lib/router/portal/schema";
import { inviteStanding, inviteStatus, sessionLimit } from "@/lib/router/portal/invite-rules";

const ROUTER = "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11";
const ANA = "0b8f2b1e-6a31-4d1f-a0a4-000000000001";
const ME = "0b8f2b1e-6a31-4d1f-a0a4-000000000002";
const NOW = new Date("2030-01-10T12:00:00Z");
const DAY = 86_400_000;

const db = vi.hoisted(() => ({
    upsert: vi.fn(async (_: unknown) => ({})),
    invite: null as null | Record<string, unknown>,
    invites: [] as Record<string, unknown>[],
    updated: vi.fn(async (_: unknown) => ({})),
    guests: [] as Record<string, unknown>[],
    guestUpdates: vi.fn(async (_: unknown) => ({})),
    users: vi.fn(async (_: unknown) => [] as Record<string, unknown>[]),
    dropped: vi.fn(async (_router: unknown, _server: string, _names: ReadonlySet<string>) => undefined),
    active: [] as Record<string, string>[]
}));

vi.mock("@polaris/db", () => ({
    VISIBLE_USER: { bannedAt: null },
    prisma: {
        user: { findMany: db.users },
        routerPortalInvite: {
            upsert: db.upsert,
            findUnique: async () => db.invite,
            findMany: async () => db.invites,
            update: db.updated
        },
        routerPortalGuest: {
            findMany: async () => db.guests,
            updateMany: db.guestUpdates
        },
        $transaction: async (all: Promise<unknown>[]) => Promise.all(all)
    }
}));
vi.mock("@/lib/router/portal/service", () => ({
    PortalRefusal: class extends Error {},
    dropUsers: db.dropped,
    portalTarget: async () => ({ server: "hs", router: { list: async () => db.active } })
}));

const invites = await import("@/lib/router/portal/invites");

const request = (extra: object = {}) => ({
    r: ROUTER,
    n: "guest1",
    who: { kind: "people", userIds: [ANA] },
    startsAt: new Date(Date.now() + 7 * DAY).toISOString(),
    endsAt: new Date(Date.now() + 10 * DAY).toISOString(),
    ...extra
});

beforeEach(() => {
    vi.clearAllMocks();
    db.invite = null;
    db.invites = [];
    db.guests = [];
    db.active = [];
    db.users.mockResolvedValue([{ id: ANA, name: "Ana", username: "ana" }]);
});

describe("what is asked", () => {
    it("takes no window that ends before it starts or in the past", () => {
        const day = (n: number) => new Date(Date.now() + n * DAY).toISOString();
        expect(inviteSchema.safeParse(request({ startsAt: day(3), endsAt: day(2) })).success).toBe(false);
        expect(inviteSchema.safeParse(request({ startsAt: null, endsAt: day(-1) })).success).toBe(false);
        expect(inviteSchema.safeParse(request({ startsAt: null, endsAt: null })).success).toBe(true);
    });

    it("takes nobody, more than fifty, or something that is not an account id as no request", () => {
        for (const userIds of [[], Array.from({ length: 51 }, () => ANA), ["ana"]])
            expect(inviteSchema.safeParse(request({ who: { kind: "people", userIds } })).success).toBe(false);
    });
});

describe("inviting", () => {
    it("stores the window, never names the inviter, and ends access already running", async () => {
        db.guests = [{ id: "abcdef12-0000" }];
        const input = request();
        const made = await invites.createInvites(input, ME);
        expect(made.invitees).toEqual([{ userId: ANA, name: "Ana" }]);
        expect(made.endsAt?.toISOString()).toBe(input.endsAt);
        expect(db.users.mock.calls[0]![0]).toMatchObject({ where: { id: { in: [ANA], not: ME }, bannedAt: null } });
        expect(db.upsert.mock.calls[0]![0]).toMatchObject({ create: { userId: ANA, invitedById: ME, revokedAt: null } });
        // The window has not opened: whoever is on now is put off.
        expect(db.dropped).toHaveBeenCalledWith(expect.anything(), "hs", new Set(["g-abcdef12"]));
    });

    it("refuses a group too large to message at once", async () => {
        db.users.mockResolvedValue(Array.from({ length: 51 }, (_, i) => ({ id: `u${i}`, name: "n" })));
        await expect(
            invites.createInvites(request({ who: { kind: "group", groupId: ME } }), ME)
        ).rejects.toMatchObject({ code: "tooMany" });
        expect(db.upsert).not.toHaveBeenCalled();
    });
});

describe("revoking", () => {
    it("marks the invitation, ends its access and takes the login off the router", async () => {
        db.invite = { id: "i1", routerId: ROUTER, networkId: "guest1", userId: ANA, revokedAt: null };
        db.guests = [{ id: "abcdef12-0000" }];
        await invites.revokeInvite("i1", NOW);
        expect(db.updated).toHaveBeenCalledWith({ where: { id: "i1" }, data: { revokedAt: NOW } });
        expect(db.guestUpdates.mock.calls[0]![0]).toMatchObject({ data: { revokedAt: NOW } });
        expect(db.dropped).toHaveBeenCalledWith(expect.anything(), "hs", new Set(["g-abcdef12"]));
    });

    it("says so when there is no such invitation", async () => {
        await expect(invites.revokeInvite("nope", NOW)).rejects.toMatchObject({ code: "gone" });
    });
});

describe("the list", () => {
    const row = (extra: object = {}) => ({
        id: ME,
        userId: ANA,
        startsAt: new Date(NOW.getTime() - DAY),
        endsAt: null,
        revokedAt: null,
        createdAt: NOW,
        ...extra
    });

    it("says who is connected, on which devices, and pages by cursor", async () => {
        db.invites = [row(), row({ id: "second" })];
        db.guests = [{ id: "abcdef12-0000", userId: ANA, mac: "AA:BB:CC:00:11:22" }];
        db.active = [{ server: "hs", user: "g-abcdef12" }];
        const page = await invites.listInvitePage({ r: ROUTER, n: "guest1", limit: 1 }, NOW);
        expect(page.items).toHaveLength(1);
        expect(page.items[0]).toMatchObject({
            name: "Ana",
            status: "connected",
            devices: [{ mac: "AA:BB:CC:00:11:22", online: true }]
        });
        expect(page.next).toBe(`${NOW.getTime()}_${ME}`);
    });

    it("tells invited, pending, ended and revoked apart", () => {
        const at = (extra: object) => inviteStatus(row(extra), false, NOW);
        expect(at({})).toBe("invited");
        expect(at({ startsAt: new Date(NOW.getTime() + DAY) })).toBe("pending");
        expect(at({ endsAt: NOW })).toBe("ended");
        expect(at({ revokedAt: NOW })).toBe("revoked");
    });

    it("holds an account to its window, and others out of an invited-only network", () => {
        expect(inviteStanding(null, "invited", NOW).allowed).toBe(false);
        expect(inviteStanding(null, "accounts", NOW).allowed).toBe(true);
        expect(inviteStanding(row({ endsAt: NOW }), "anyone", NOW).allowed).toBe(false);
        expect(sessionLimit(null, new Date(NOW.getTime() + 90_000), NOW)).toBe(2);
        expect(sessionLimit(60, null, NOW)).toBe(60);
    });
});
