/**
 * Places follow the workspace that is open: the list shows the open shelf's
 * places, a new place is stamped with that shelf, somebody who is not a member
 * of the open organization sees and changes none of its places, and places made
 * before places could belong to an organization stay on the personal shelf.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const currentShelf = vi.fn(async (_userId: string) => ({ orgId: null as string | null, orgName: null }));
const orgAccess = vi.fn(
    async (_actor: unknown, _orgId: string): Promise<{ role: string | null; permissions: readonly string[] } | null> =>
        null
);
vi.mock("@/lib/workspace-host", () => ({ currentShelf, orgAccess }));

interface Row {
    id: string;
    installedAppId: string;
    orgId: string | null;
    name: string;
    kind: string;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
}

let rows: Row[] = [];

/** The subset of a Prisma where clause the places module writes. */
function matches(row: Row, where: Record<string, unknown>): boolean {
    for (const [key, value] of Object.entries(where)) {
        if (value && typeof value === "object" && "in" in value) {
            if (!(value as { in: string[] }).in.includes(row[key as keyof Row] as string)) return false;
        } else if (row[key as keyof Row] !== value) return false;
    }
    return true;
}

function view(row: Row) {
    return { ...row, _count: { cameras: 0 } };
}

const create = vi.fn(async ({ data }: { data: Omit<Row, "id" | "latitude" | "longitude"> }) => {
    const row: Row = { latitude: null, longitude: null, address: null, ...data, id: `p${rows.length + 1}` };
    rows.push(row);
    return view(row);
});

vi.mock("@polaris/db", () => ({
    prisma: {
        place: {
            findMany: async ({ where }: { where: Record<string, unknown> }) =>
                rows.filter((row) => matches(row, where)).map(view),
            findFirst: async ({ where }: { where: Record<string, unknown> }) => {
                const row = rows.find((candidate) => matches(candidate, where));
                return row ? view(row) : null;
            },
            create,
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
                const row = rows.find((candidate) => candidate.id === where.id)!;
                Object.assign(row, data);
                return view(row);
            },
            count: async ({ where }: { where: Record<string, unknown> }) =>
                rows.filter((row) => matches(row, where)).length,
            delete: async ({ where }: { where: { id: string } }) => {
                rows = rows.filter((row) => row.id !== where.id);
            }
        },
        camera: { updateMany: async () => ({ count: 0 }) }
    }
}));

const { openPlaceShelf, placeShelfWhere } = await import("@polaris-app/places/src/lib/shelf");
const places = await import("@polaris-app/places/src/lib/places");

const ORG = "00000000-0000-4000-8000-000000000001";
const INSTALL = "install";
const user = { id: "member", isAdmin: false };

function place(id: string, orgId: string | null, name = id): Row {
    return { id, installedAppId: INSTALL, orgId, name, kind: "house", address: null, latitude: null, longitude: null };
}

const personal = { orgId: null, member: true, canManage: true };
const orgShelf = { orgId: ORG, member: true, canManage: true };
const reader = { orgId: ORG, member: true, canManage: false };
const outsider = { orgId: ORG, member: false, canManage: false };

beforeEach(() => {
    currentShelf.mockReset();
    orgAccess.mockReset();
    create.mockClear();
    rows = [place("legacy", null, "Home"), place("office", ORG, "Office")];
});

describe("the open shelf", () => {
    it("is the personal one when no organization is open", async () => {
        currentShelf.mockResolvedValue({ orgId: null, orgName: null });
        expect(await openPlaceShelf(user)).toEqual(personal);
        expect(orgAccess).not.toHaveBeenCalled();
    });

    it("lets a member whose role manages places change them", async () => {
        currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Example" } as never);
        orgAccess.mockResolvedValue({ role: "admin", permissions: ["org.read", "places.manage"] });
        expect(await openPlaceShelf(user)).toEqual(orgShelf);
    });

    it("lets a member who only reads see the places but not change them", async () => {
        currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Example" } as never);
        orgAccess.mockResolvedValue({ role: "viewer", permissions: ["org.read"] });
        expect(await openPlaceShelf(user)).toEqual(reader);
    });

    it("refuses somebody who is no longer a member", async () => {
        currentShelf.mockResolvedValue({ orgId: ORG, orgName: "Example" } as never);
        orgAccess.mockResolvedValue(null);
        expect(await openPlaceShelf(user)).toEqual(outsider);
    });

    it("filters by organization, and to nothing for a non-member", () => {
        expect(placeShelfWhere(personal)).toEqual({ orgId: null });
        expect(placeShelfWhere(orgShelf)).toEqual({ orgId: ORG });
        expect(placeShelfWhere(outsider)).toEqual({ id: { in: [] } });
    });
});

describe("the list", () => {
    it("keeps legacy places, with no organization, on the personal shelf", async () => {
        expect((await places.listPlaces(INSTALL, personal)).map((row) => row.id)).toEqual(["legacy"]);
    });

    it("shows an organization only its own places", async () => {
        expect((await places.listPlaces(INSTALL, orgShelf)).map((row) => row.id)).toEqual(["office"]);
    });

    it("shows a non-member nothing and creates nothing", async () => {
        expect(await places.listPlaces(INSTALL, outsider)).toEqual([]);
        expect(create).not.toHaveBeenCalled();
    });

    it("gives an organization with no places a first one of its own", async () => {
        rows = [place("legacy", null)];
        const listed = await places.listPlaces(INSTALL, orgShelf);
        expect(listed).toHaveLength(1);
        expect(create.mock.calls[0]![0].data.orgId).toBe(ORG);
    });

    it("does not resolve another shelf's place by id", async () => {
        expect(await places.getPlace(INSTALL, "legacy", orgShelf)).toBeNull();
        expect(await places.getPlace(INSTALL, "office", outsider)).toBeNull();
        expect((await places.getPlace(INSTALL, "office", orgShelf))?.id).toBe("office");
    });
});

describe("changing places", () => {
    const input = { name: "Workshop", kind: "other", address: "" };

    it("stamps a new place with the open organization", async () => {
        await places.createPlace(INSTALL, input, orgShelf);
        expect(create.mock.calls[0]![0].data.orgId).toBe(ORG);
    });

    it("keeps a new place personal with no organization open", async () => {
        await places.createPlace(INSTALL, input, personal);
        expect(create.mock.calls[0]![0].data.orgId).toBeNull();
    });

    it("refuses a member whose role may not manage places", async () => {
        await expect(places.createPlace(INSTALL, input, reader)).rejects.toThrow("You do not have access to that");
        await expect(places.updatePlace(INSTALL, "office", input, reader)).rejects.toThrow(
            "You do not have access to that"
        );
    });

    it("refuses a non-member", async () => {
        await expect(places.createPlace(INSTALL, input, outsider)).rejects.toThrow("You do not have access to that");
        await expect(places.deletePlace(INSTALL, "office", outsider)).rejects.toThrow("You do not have access to that");
    });

    it("does not reach a place on another shelf", async () => {
        await expect(places.updatePlace(INSTALL, "legacy", input, orgShelf)).rejects.toThrow("Place not found");
        await expect(places.updatePlace(INSTALL, "office", input, personal)).rejects.toThrow("Place not found");
    });

    it("keeps the last place of each shelf", async () => {
        rows.push(place("second", null));
        await expect(places.deletePlace(INSTALL, "office", orgShelf)).rejects.toThrow(
            "There has to be somewhere for cameras to be"
        );
    });
});
