/**
 * Opening a venue by id follows the open workspace: another organization's
 * venue is refused as if it did not exist, a venue that belongs to no
 * organization stays reachable from every shelf, and a linked device is held to
 * its own venue rather than scoped. Callers known only by user id (API keys,
 * MCP) read the shelf of their active account.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "org-a";
const ORG_B = "org-b";
const LEGACY = "venue-legacy";
const IN_A = "venue-a";
const IN_B = "venue-b";

type Where = { id?: string; orgId?: string | null; OR?: { orgId: string | null }[] };

const state = vi.hoisted(() => ({
    venues: [] as { id: string; orgId: string | null }[],
    /** The organization each user has open; absent means the personal shelf. */
    open: new Map<string, string>(),
    /** Organization ids each user belongs to. */
    members: new Map<string, string[]>(),
    /** Users whose account may act. */
    accounts: new Set<string>()
}));

function matches(venue: { id: string; orgId: string | null }, where: Where): boolean {
    if (where.id !== undefined && venue.id !== where.id) return false;
    if ("orgId" in where && venue.orgId !== where.orgId) return false;
    if (where.OR && !where.OR.some((arm) => arm.orgId === venue.orgId)) return false;
    return true;
}

vi.mock("@polaris/db", () => ({
    prisma: {
        hospitalityVenue: {
            findFirst: vi.fn(async ({ where }: { where: Where }) => state.venues.find((v) => matches(v, where)) ?? null),
            findMany: vi.fn(async ({ where }: { where: Where }) => state.venues.filter((v) => matches(v, where)))
        }
    }
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        workspaceScope: {
            currentShelf: async (userId: string) => {
                const orgId = state.open.get(userId) ?? null;
                return { orgId, orgName: orgId ? `Org ${orgId}` : null };
            },
            orgAccess: async (user: { id: string }, orgId: string) =>
                (state.members.get(user.id) ?? []).includes(orgId) ? { permissions: ["hospitality.manage"] } : null,
            activeAccount: async (userId: string) => (state.accounts.has(userId) ? { id: userId, name: userId, isAdmin: false } : null)
        }
    }
}));

import * as shelf from "@polaris-app/hospitality/src/lib/shelf";

const member = { id: "u-member", name: "Member" };

beforeEach(() => {
    state.venues = [
        { id: LEGACY, orgId: null },
        { id: IN_A, orgId: ORG_A },
        { id: IN_B, orgId: ORG_B }
    ];
    state.open = new Map([[member.id, ORG_A]]);
    state.members = new Map([[member.id, [ORG_A, ORG_B]]]);
    state.accounts = new Set([member.id]);
});

describe("opening a venue by id", () => {
    it("refuses another organization's venue even to a member of it", async () => {
        await expect(shelf.venueOnShelf(member, IN_B)).rejects.toMatchObject({ key: "orders.gone" });
    });

    it("opens the open organization's venue and a venue with no organization", async () => {
        await expect(shelf.venueOnShelf(member, IN_A)).resolves.toBeUndefined();
        await expect(shelf.venueOnShelf(member, LEGACY)).resolves.toBeUndefined();
    });

    it("the personal shelf opens only venues with no organization", async () => {
        state.open.delete(member.id);
        await expect(shelf.venueOnShelf(member, LEGACY)).resolves.toBeUndefined();
        await expect(shelf.venueOnShelf(member, IN_A)).rejects.toMatchObject({ key: "orders.gone" });
    });

    it("an organization the person left lists only venues with no organization", async () => {
        state.members.set(member.id, []);
        await expect(shelf.venueOnShelf(member, IN_A)).rejects.toMatchObject({ key: "orders.gone" });
        await expect(shelf.venueOnShelf(member, LEGACY)).resolves.toBeUndefined();
    });

    it("a linked device is not scoped by shelf", async () => {
        await expect(shelf.venueOnShelf({ id: "d1", name: "Till", device: true, venueId: IN_B }, IN_B)).resolves.toBeUndefined();
    });
});

describe("reads for a caller known by user id", () => {
    it("filter a venue off the shelf to nothing and list only the shelf's venues", async () => {
        expect(await shelf.venueFilter(IN_B, member.id)).toEqual({ venueId: { in: [] } });
        expect(await shelf.venueFilter(LEGACY, member.id)).toEqual({ venueId: LEGACY });
        expect(await shelf.venueFilter(null, member.id)).toEqual({ venueId: { in: [LEGACY, IN_A] } });
    });

    it("fall back to the personal shelf for an account that may not act", async () => {
        expect(await shelf.shelfForUser("u-gone")).toMatchObject({ orgId: null, member: true });
        expect(await shelf.venueFilter(null, "u-gone")).toEqual({ venueId: { in: [LEGACY] } });
    });
});
