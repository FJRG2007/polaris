/**
 * Venues follow the workspace that is open: a venue made on an organization's
 * shelf belongs to it, that shelf lists its own venues and the ones that belong
 * to none, and a venue made before venues could belong to an organization stays
 * on every shelf until a manager assigns it. Moving a venue between none and an
 * organization takes a member who manages that organization's venues.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const currentShelf = vi.fn(async (_userId: string) => ({ orgId: null as string | null, orgName: null as string | null }));
const orgAccess = vi.fn(
    async (_actor: unknown, _orgId: string): Promise<{ role: string | null; permissions: readonly string[] } | null> =>
        null
);
vi.mock("@/lib/workspace-host", () => ({ currentShelf, orgAccess }));

const venue = { orgId: null as string | null };
vi.mock("@polaris/db", () => ({
    prisma: { hospitalityVenue: { findUnique: async () => ({ ...venue }) } }
}));

const shelf = await import("@polaris-app/hospitality/src/lib/shelf");
const { saveVenue } = await import("@polaris-app/hospitality/src/lib/catalog");

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const user = { id: "member", isAdmin: false };

beforeEach(() => {
    currentShelf.mockReset();
    orgAccess.mockReset();
    currentShelf.mockResolvedValue({ orgId: null, orgName: null });
    orgAccess.mockResolvedValue(null);
    venue.orgId = null;
});

function openOrg(permissions: readonly string[] | null) {
    currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Acme" });
    orgAccess.mockResolvedValue(permissions ? { role: "member", permissions } : null);
}

describe("the open shelf", () => {
    it("is personal and unrestricted when no organization is open", async () => {
        const open = await shelf.openVenueShelf(user);
        expect(open).toEqual({ orgId: null, orgName: "", member: true, canManage: true });
        expect(shelf.venueShelfWhere(open)).toEqual({ orgId: null });
        expect(shelf.stampOrg(open)).toBeNull();
    });

    it("lists the organization's venues and the unassigned ones to a member", async () => {
        openOrg([]);
        const open = await shelf.openVenueShelf(user);
        expect(open).toMatchObject({ orgId: ORG, orgName: "Acme", member: true, canManage: false });
        expect(shelf.venueShelfWhere(open)).toEqual({ OR: [{ orgId: null }, { orgId: ORG }] });
        expect(shelf.stampOrg(open)).toBe(ORG);
    });

    it("lists only the unassigned venues to someone who left the organization", async () => {
        openOrg(null);
        const open = await shelf.openVenueShelf(user);
        expect(open).toMatchObject({ member: false, canManage: false });
        expect(shelf.venueShelfWhere(open)).toEqual({ orgId: null });
        expect(shelf.stampOrg(open)).toBeNull();
    });

    it("is not applied to a linked device", async () => {
        const open = await shelf.openVenueShelf({ ...user, device: { id: "d" } } as never);
        expect(open).toBeNull();
        expect(shelf.venueShelfWhere(open)).toEqual({});
        expect(currentShelf).not.toHaveBeenCalled();
    });

    it("lets only a manager of the open organization assign to it", async () => {
        openOrg([shelf.ORG_VENUES_PERMISSION]);
        const manager = await shelf.openVenueShelf(user);
        expect(manager?.canManage).toBe(true);
        expect(shelf.mayAssign(manager, ORG)).toBe(true);
        expect(shelf.mayAssign(manager, OTHER)).toBe(false);
        expect(shelf.mayAssign(manager, null)).toBe(true);
        openOrg([]);
        expect(shelf.mayAssign(await shelf.openVenueShelf(user), ORG)).toBe(false);
    });
});

describe("saving a venue", () => {
    it("refuses a non-manager assigning an unassigned venue to the open organization", async () => {
        openOrg([]);
        await expect(saveVenue({ id: "venue-1", name: "Bar", orgId: ORG } as never, user)).rejects.toThrow(
            "venues.orgManageOnly"
        );
    });

    it("refuses moving a venue out of an organization from another shelf", async () => {
        venue.orgId = OTHER;
        openOrg([shelf.ORG_VENUES_PERMISSION]);
        await expect(saveVenue({ id: "venue-1", name: "Bar", orgId: null } as never, user)).rejects.toThrow(
            "venues.orgManageOnly"
        );
    });

    it("refuses a non-manager creating a venue on the organization's shelf", async () => {
        openOrg([]);
        await expect(saveVenue({ name: "New" } as never, user)).rejects.toThrow("venues.orgManageOnly");
    });
});
