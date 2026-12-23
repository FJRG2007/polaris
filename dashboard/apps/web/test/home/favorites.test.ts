/** Favorites hold only what still exists and what the account may open. */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const ME = "00000000-0000-4000-8000-0000000000aa";
const INSTALL = "00000000-0000-4000-8000-0000000000bb";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

let rows: Row[] = [];
let tables: Record<"placeDevice" | "camera" | "ups" | "storageConnection", Row[]>;
let administers = false;
let lentNas: string[] = [];

/** The few filters these queries use. */
function matches(row: Row, where: Row): boolean {
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "AND") return wanted.every((one: Row) => matches(row, one));
        if (key === "OR") return wanted.some((one: Row) => matches(row, one));
        if (wanted && typeof wanted === "object") {
            if ("in" in wanted) return wanted.in.includes(row[key]);
            if ("not" in wanted) return row[key] !== wanted.not;
        }
        return row[key] === wanted;
    });
}

const table = (name: keyof typeof tables) => ({
    findMany: async ({ where }: Row) => tables[name].filter((row) => matches(row, where)),
    count: async ({ where }: Row) => tables[name].filter((row) => matches(row, where)).length
});

vi.mock("@polaris/db", () => ({
    prisma: {
        placeDevice: table("placeDevice"),
        camera: table("camera"),
        ups: table("ups"),
        storageConnection: table("storageConnection"),
        placeFavorite: {
            findMany: async ({ where, take }: Row) =>
                rows.filter((row) => matches(row, where)).slice(0, take),
            count: async ({ where }: Row) => rows.filter((row) => matches(row, where)).length,
            deleteMany: async ({ where }: Row) => {
                rows = rows.filter((row) => !matches(row, where));
            },
            createMany: async ({ data }: Row) => {
                for (const row of data)
                    if (!rows.some((held) => matches(held, row))) rows.push(row);
            }
        }
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: { sessionCan: async () => administers },
        accessGrants: { grantedSubjects: async () => new Map(lentNas.map((one) => [one, "view"])) }
    }
}));
vi.mock("@polaris-app/places/src/lib/rooms", () => ({}));
vi.mock("@polaris-app/places/src/lib/cameras", () => ({}));
vi.mock("@polaris-app/places/src/lib/devices", () => ({}));
vi.mock("@polaris-app/places/src/lib/sharing", () => ({
    onlyReachable: (things: unknown[]) => things,
    reachesCamera: (reach: Row, one: string) => reach.everything || reach.cameras.has(one),
    reachesDevice: (reach: Row, one: string) => reach.everything || reach.devices.has(one)
}));

const favorites = await import("@polaris-app/places/src/lib/favorites");
const { reachesListed } = await import("@polaris-app/places/src/lib/place-hardware");

const starred = (target: string, userId = ME) => ({ userId, installedAppId: INSTALL, target });

beforeEach(() => {
    rows = [];
    administers = false;
    lentNas = [];
    tables = {
        placeDevice: [{ id: id(1), installedAppId: INSTALL }],
        camera: [{ id: id(2), installedAppId: INSTALL }],
        ups: [{ id: id(3) }],
        storageConnection: [
            { id: id(4), kind: "unifi-unas", ownerId: ME },
            { id: id(5), kind: "unifi-unas", ownerId: "someone" }
        ]
    };
});

describe("a favorite whose thing is gone", () => {
    it("is dropped when the list is read, of every kind", async () => {
        const live = [`device:${id(1)}`, `camera:${id(2)}`, `ups:${id(3)}`, `nas:${id(4)}`];
        const dead = ["device", "camera", "ups", "nas"].map((kind) => `${kind}:${id(9)}`);
        rows = [...live, ...dead, "device:made-up"].map((target) => starred(target));
        expect(await favorites.listFavorites(ME, INSTALL)).toEqual(live);
        expect(rows.map((row) => row.target)).toEqual(live);
    });

    it("goes for everybody when its device is deleted", async () => {
        rows = [starred(`device:${id(1)}`), starred(`device:${id(1)}`, "other")];
        await favorites.dropFavoritesOf("device", id(1));
        expect(rows).toEqual([]);
    });
});

describe("how many one account keeps", () => {
    it("refuses one past the limit, and still answers a repeat of one it has", async () => {
        rows = Array.from({ length: favorites.MAX_FAVORITES }, (_, n) =>
            starred(`device:${id(n + 100)}`)
        );
        await expect(favorites.setFavorite(ME, INSTALL, `device:${id(1)}`, true)).rejects.toThrow(
            "too many favorites"
        );
        await favorites.setFavorite(ME, INSTALL, `device:${id(100)}`, true);
        expect(rows).toHaveLength(favorites.MAX_FAVORITES);
    });
});

describe("what may be made a favorite", () => {
    const visitor = {
        everything: false,
        devices: new Map([[id(1), "view"]]),
        cameras: new Map(),
        upses: new Map(),
        deviceActions: new Map()
    };
    const resident = { ...visitor, everything: true };
    const reaches = (reach: Row, kind: "device" | "camera" | "ups" | "nas", one: string) =>
        reachesListed(INSTALL, { id: ME } as never, reach as never, kind, one);

    it("is what a visitor was lent, and nothing else", async () => {
        expect(await reaches(visitor, "device", id(1))).toBe(true);
        expect(await reaches(visitor, "device", id(9))).toBe(false);
        expect(await reaches(visitor, "camera", id(2))).toBe(false);
        expect(await reaches(visitor, "ups", id(3))).toBe(false);
        expect(await reaches(visitor, "nas", id(5))).toBe(false);
        lentNas = [id(5)];
        expect(await reaches(visitor, "nas", id(5))).toBe(true);
    });

    it("has to exist, whoever asks", async () => {
        administers = true;
        for (const kind of ["device", "camera", "ups", "nas"] as const)
            expect(await reaches(resident, kind, id(9))).toBe(false);
        expect(await reaches(resident, "camera", id(2))).toBe(true);
        expect(await reaches(resident, "ups", id(3))).toBe(true);
        expect(await reaches(resident, "nas", id(4))).toBe(true);
    });
});
