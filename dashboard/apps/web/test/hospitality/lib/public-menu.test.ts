/**
 * The guest menu by QR on the server: a venue's link is made once on the first
 * ask (two managers asking at once share it), opens that venue's menu only
 * while it is on, opens nothing for another venue's or an old link, and a
 * picture only when that menu shows it. The public route answers the same,
 * with the slug as its only key and a limit per address.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SUN = "0196f1d2-0000-7000-8000-0000000000a1";
const MOON = "0196f1d2-0000-7000-8000-0000000000a2";
const PICTURE = "local:00000000-0000-0000-0000-0000000000f1";
const HIDDEN_PICTURE = "local:00000000-0000-0000-0000-0000000000f2";

interface Venue {
    id: string;
    name: string;
    currency: string;
    country: string;
    timeZone: string;
    menuEnabled: boolean;
    menuSlug: string | null;
}

const db = vi.hoisted(() => ({
    venues: [] as Venue[],
    overrides: [] as Array<{ venueId: string; productId: string; price: number | null; available: boolean }>,
    audit: vi.fn(async () => undefined),
    publish: vi.fn(),
    readPicture: vi.fn(async () => ({ bytes: Buffer.from("img"), type: "image/webp" })),
    rateLimit: vi.fn(async () => ({ ok: true }))
}));

vi.mock("@polaris/db", () => {
    const venue = {
        updateMany: vi.fn(async ({ where, data }: { where: { id: string; menuSlug?: null }; data: Partial<Venue> }) => {
            const row = db.venues.find((v) => v.id === where.id && (!("menuSlug" in where) || v.menuSlug === null));
            if (!row) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
        }),
        findUnique: vi.fn(async ({ where }: { where: { id?: string; menuSlug?: string } }) => {
            const row = db.venues.find((v) => (where.id ? v.id === where.id : v.menuSlug === where.menuSlug));
            return row ? { ...row } : null;
        })
    };
    const prisma = {
        hospitalityVenue: venue,
        hospitalityCategory: {
            findMany: vi.fn(async () => [{ id: "c1", name: "Tapas", color: "amber", imageUrl: `/api/hospitality/images?i=${encodeURIComponent(PICTURE)}`, translations: null }])
        },
        hospitalityProduct: {
            findMany: vi.fn(async ({ where }: { where: { areaId: null; openPrice: false } }) => {
                // The shared menu only, and never a product priced at sale: it has no price to show a guest.
                expect(where).toEqual({ areaId: null, openPrice: false, orgId: null });
                return [
                    { id: "p1", categoryId: "c1", areaId: null, name: "Bravas", description: "", price: 550, imageUrl: null, allergens: ["eggs"], available: true, schedule: null, translations: { en: { name: "Spicy potatoes" } } },
                    { id: "p2", categoryId: "c1", areaId: null, name: "Pulpo", description: "", price: 1450, imageUrl: null, allergens: [], available: true, schedule: null, translations: null }
                ];
            })
        },
        hospitalityPriceOverride: {
            findMany: vi.fn(async ({ where }: { where: { venueId: string } }) => db.overrides.filter((o) => o.venueId === where.venueId))
        },
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(prisma))
    };
    return { prisma, Prisma: {} };
});
vi.mock("@polaris/app-host", () => ({
    host: {
        domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.test/") },
        requestContext: { clientIp: vi.fn(async () => "203.0.113.9") },
        rateLimitService: { rateLimit: db.rateLimit }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));
vi.mock("@polaris-app/hospitality/src/lib/pictures", () => ({ readPicture: db.readPicture }));

const lib = await import("@polaris-app/hospitality/src/lib/public-menu");
const route = await import("@polaris-app/hospitality/src/routes/api/hospitality/menu/route");

const manager = { id: "u1", name: "Marta" };

function venue(id: string, over: Partial<Venue> = {}): Venue {
    return { id, name: id === SUN ? "Bar Sol" : "Bar Luna", currency: "EUR", country: "ES", timeZone: "", menuEnabled: false, menuSlug: null, ...over };
}

const slugOf = (id: string) => db.venues.find((v) => v.id === id)?.menuSlug ?? "";

beforeEach(() => {
    db.venues = [venue(SUN), venue(MOON)];
    db.overrides = [];
    db.audit.mockClear();
    db.readPicture.mockClear();
    db.rateLimit.mockClear();
    db.rateLimit.mockImplementation(async () => ({ ok: true }));
    lib.forgetPublicMenus();
});

describe("a venue's menu link", () => {
    it("is made once, off, and shared by every later ask", async () => {
        const first = await lib.menuLink(SUN);
        const second = await lib.menuLink(SUN);
        expect(first.enabled).toBe(false);
        expect(first.link).toMatch(/^https:\/\/polaris\.example\.test\/hospitality-link\/m\/[A-Za-z0-9_-]{24}$/);
        expect(second.link).toBe(first.link);
        expect(slugOf(SUN)).not.toBe("");
    });

    it("opens nothing until a manager turns it on, and the turn is audited", async () => {
        await lib.menuLink(SUN);
        expect(await lib.readPublicMenu(slugOf(SUN))).toBeNull();
        await lib.setMenuEnabled(SUN, true, manager);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, { venueId: SUN, kind: "menu.public.on" });
        const menu = await lib.readPublicMenu(slugOf(SUN));
        expect(menu?.venue.name).toBe("Bar Sol");
        expect(menu?.products.map((p) => p.name)).toEqual(["Bravas", "Pulpo"]);
        await lib.setMenuEnabled(SUN, false, manager);
        expect(await lib.readPublicMenu(slugOf(SUN))).toBeNull();
    });

    it("stops opening with the old link once it is changed", async () => {
        await lib.setMenuEnabled(SUN, true, manager);
        const old = slugOf(SUN);
        const changed = await lib.changeMenuLink(SUN, manager);
        expect(changed.link.endsWith(old)).toBe(false);
        expect(await lib.readPublicMenu(old)).toBeNull();
        expect(await lib.readPublicMenu(slugOf(SUN))).not.toBeNull();
    });

    it("shows each venue its own prices and sold-out dishes, never another's", async () => {
        await lib.setMenuEnabled(SUN, true, manager);
        await lib.setMenuEnabled(MOON, true, manager);
        db.overrides = [
            { venueId: SUN, productId: "p1", price: 600, available: true },
            { venueId: MOON, productId: "p1", price: null, available: false }
        ];
        const sun = await lib.readPublicMenu(slugOf(SUN));
        const moon = await lib.readPublicMenu(slugOf(MOON));
        expect(sun?.products[0]).toMatchObject({ price: 600, soldOut: false });
        expect(moon?.products[0]).toMatchObject({ price: 550, soldOut: true });
        expect(moon?.venue.name).toBe("Bar Luna");
    });

    it("answers nothing for a malformed or unknown slug", async () => {
        expect(await lib.readPublicMenu("../../etc")).toBeNull();
        expect(await lib.readPublicMenu("A".repeat(24))).toBeNull();
    });

    it("hands out only a picture the menu shows", async () => {
        await lib.setMenuEnabled(SUN, true, manager);
        expect(await lib.readMenuPicture(slugOf(SUN), PICTURE)).not.toBeNull();
        expect(await lib.readMenuPicture(slugOf(SUN), HIDDEN_PICTURE)).toBeNull();
        await lib.setMenuEnabled(SUN, false, manager);
        expect(await lib.readMenuPicture(slugOf(SUN), PICTURE)).toBeNull();
        expect(db.readPicture).toHaveBeenCalledTimes(1);
    });
});

describe("the public menu route", () => {
    const get = (query: string) => route.GET(new Request(`https://polaris.example.test/api/hospitality/menu?${query}`));

    it("answers the menu, never cached, for a venue that has it on", async () => {
        await lib.setMenuEnabled(SUN, true, manager);
        const answer = await get(`s=${slugOf(SUN)}`);
        expect(answer.status).toBe(200);
        expect(answer.headers.get("cache-control")).toBe("no-store");
        const body = (await answer.json()) as { products: Array<{ translations: unknown }> };
        expect(body.products[0]?.translations).toEqual({ en: { name: "Spicy potatoes", description: "" } });
        expect(db.rateLimit).toHaveBeenCalledWith("hospitality.menu.read:203.0.113.9", expect.any(Number), 60_000);
    });

    it("answers 404 for a venue that has it off, an unknown slug or none", async () => {
        await lib.menuLink(SUN);
        expect((await get(`s=${slugOf(SUN)}`)).status).toBe(404);
        expect((await get(`s=${"B".repeat(24)}`)).status).toBe(404);
        expect((await get("")).status).toBe(404);
    });

    it("serves a picture the menu shows and refuses any other", async () => {
        await lib.setMenuEnabled(SUN, true, manager);
        const shown = await get(`s=${slugOf(SUN)}&i=${encodeURIComponent(PICTURE)}`);
        expect(shown.status).toBe(200);
        expect(shown.headers.get("content-type")).toBe("image/webp");
        expect((await get(`s=${slugOf(SUN)}&i=${encodeURIComponent(HIDDEN_PICTURE)}`)).status).toBe(404);
    });

    it("asks an address that asks too often to wait, before reading anything", async () => {
        db.rateLimit.mockImplementation(async () => ({ ok: false }));
        const answer = await get(`s=${"C".repeat(24)}`);
        expect(answer.status).toBe(429);
        expect(answer.headers.get("retry-after")).toBe("60");
    });
});
