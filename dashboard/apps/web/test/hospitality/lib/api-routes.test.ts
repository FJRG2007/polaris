/**
 * The REST API's routes (`/api/hospitality/v1/...`): no key or a bad one is
 * 401 and a key without the screen's scope 403, before anything is read; a
 * key over its budget waits with 429; a bad query or body is 400 with the
 * field; pages hold to their caps; an id of another venue is never answered
 * with this one; a POST with the caller's id records once; a refusal of the
 * business rules keeps its meaning (409, 404); nothing internal leaks and
 * nothing is cached.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";
const OTHER = "0196f1d2-0000-7000-8000-0000000000d2";
const PRODUCT = "0196f1d2-0000-7000-8000-0000000000c1";
const ITEM = "0196f1d2-0000-7000-8000-0000000000e1";
const MOVE = "0196f1d2-0000-7000-8000-0000000000f1";
const BOOKING = "0196f1d2-0000-7000-8000-0000000000a1";
const USER = "0196f1d2-0000-7000-8000-000000000001";

class Refusal extends Error {
    constructor(readonly key: string, readonly values?: Record<string, string>) {
        super(key);
    }
}

const state = vi.hoisted(() => ({
    principal: null as null | { keyId: string; userId: string; scopes: string[] },
    limited: new Set<string>(),
    rateLimit: vi.fn(),
    venues: new Set<string>(),
    product: null as null | { id: string; price: number; available: boolean },
    movement: null as null | { venueId: string; itemId: string },
    lib: {
        readVenuePage: vi.fn(),
        readOrderPage: vi.fn(),
        readApiOrder: vi.fn(),
        readMenu: vi.fn(),
        setAvailability: vi.fn(),
        setMenuPrice: vi.fn(),
        readInvoicePage: vi.fn(),
        readInvoice: vi.fn(),
        readReport: vi.fn(),
        readAllVenues: vi.fn(),
        readItems: vi.fn(),
        recordMovement: vi.fn(),
        readReservationPage: vi.fn(),
        reservationVenue: vi.fn(),
        saveReservation: vi.fn(),
        readCustomers: vi.fn()
    }
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        apiKeyAuth: { authenticateApiKey: vi.fn(async () => state.principal) },
        rateLimitService: { rateLimit: state.rateLimit }
    }
}));
vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        user: { findUnique: vi.fn(async () => ({ name: "Owner" })) },
        hospitalityProduct: {
            findUnique: vi.fn(async () => state.product),
            findUniqueOrThrow: vi.fn(async () => state.product)
        },
        hospitalityPriceOverride: { findUnique: vi.fn(async () => ({ available: false, price: null })) },
        hospitalityStockMovement: { findUnique: vi.fn(async () => state.movement) }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({
    hospitalityT: async () => (key: string) => `t:${key}`,
    hospitalityTFor: async () => ({ t: (key: string, values?: Record<string, unknown>) => `t:${key}${values ? JSON.stringify(values) : ""}`, locale: "en-US" })
}));
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/api-reads", () => ({
    readVenuePage: state.lib.readVenuePage,
    readOrderPage: state.lib.readOrderPage,
    readApiOrder: state.lib.readApiOrder,
    venueExists: vi.fn(async (id: string) => state.venues.has(id))
}));
// Every venue here is on the key owner's shelf; the shelf itself is tested on its own.
vi.mock("@polaris-app/hospitality/src/lib/shelf", () => ({
    venueFilter: async (venueId: string | null) => (venueId ? { venueId } : {}),
    shelfForUser: async () => null,
    venueShelfWhere: () => ({})
}));
vi.mock("@polaris-app/hospitality/src/lib/catalog", () => ({ readMenu: state.lib.readMenu, setAvailability: state.lib.setAvailability, setMenuPrice: state.lib.setMenuPrice }));
vi.mock("@polaris-app/hospitality/src/lib/invoices", () => ({ INVOICE_PAGE_MAX: 100, readInvoicePage: state.lib.readInvoicePage, readInvoice: state.lib.readInvoice }));
vi.mock("@polaris-app/hospitality/src/lib/reports", () => ({ readReport: state.lib.readReport, readAllVenues: state.lib.readAllVenues }));
vi.mock("@polaris-app/hospitality/src/lib/stock", () => ({ readItems: state.lib.readItems, recordMovement: state.lib.recordMovement }));
vi.mock("@polaris-app/hospitality/src/lib/reservations", () => ({
    RESERVATION_PAGE_MAX: 200,
    readReservationPage: state.lib.readReservationPage,
    reservationVenue: state.lib.reservationVenue,
    saveReservation: state.lib.saveReservation
}));
vi.mock("@polaris-app/hospitality/src/lib/customers", () => ({ readCustomers: state.lib.readCustomers }));

const venues = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/venues/route");
const orders = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/orders/route");
const order = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/orders/[id]/route");
const menu = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/menu/route");
const products = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/products/[id]/route");
const invoices = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/invoices/route");
const sales = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/sales/route");
const items = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/stock/items/route");
const movements = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/stock/movements/route");
const reservations = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/reservations/route");
const customers = await import("@polaris-app/hospitality/src/routes/api/hospitality/v1/customers/route");
const { encodeCursor } = await import("@polaris-app/hospitality/src/model/api");

const BASE = "https://polaris.example.test/api/hospitality/v1";
const get = (path: string) => new Request(`${BASE}${path}`, { headers: { authorization: "Bearer plk_test" } });
const send = (method: string, path: string, body: unknown) =>
    new Request(`${BASE}${path}`, { method, headers: { authorization: "Bearer plk_test", "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

function key(...scopes: string[]) {
    state.principal = { keyId: "key-1", userId: USER, scopes };
}

async function error(response: Response) {
    return ((await response.json()) as { error: { code: string; message: string } }).error;
}

beforeEach(() => {
    key("hospitality.use", "hospitality.manage");
    state.limited = new Set();
    state.venues = new Set([VENUE, OTHER]);
    state.product = { id: PRODUCT, price: 450, available: true };
    state.movement = null;
    state.rateLimit.mockReset();
    state.rateLimit.mockImplementation(async (bucket: string) => ({ ok: ![...state.limited].some((p) => bucket.startsWith(p)), retryAfterMs: 30_000 }));
    for (const fn of Object.values(state.lib)) fn.mockReset();
    state.lib.readVenuePage.mockResolvedValue({ data: [], nextCursor: null });
    state.lib.readOrderPage.mockResolvedValue({ data: [], nextCursor: null });
    state.lib.reservationVenue.mockResolvedValue(null);
});

describe("who may call", () => {
    it("answers 401 without a usable key, uncached and before reading anything", async () => {
        state.principal = null;
        const answer = await venues.GET(get("/venues"));
        expect(answer.status).toBe(401);
        expect(answer.headers.get("cache-control")).toBe("no-store");
        expect(await error(answer)).toEqual({ code: "unauthorized", message: "t:api.unauthorized" });
        expect(state.lib.readVenuePage).not.toHaveBeenCalled();
        expect(state.rateLimit).not.toHaveBeenCalled();
    });

    it("answers 403 to a key without the screen's scope, naming it", async () => {
        key("hospitality.use");
        const answer = await invoices.GET(get("/invoices"));
        expect(answer.status).toBe(403);
        expect(await error(answer)).toEqual({ code: "forbidden", message: 't:api.forbidden{"scope":"hospitality.reports.read"}' });
        expect(state.lib.readInvoicePage).not.toHaveBeenCalled();
        key("hospitality.manage");
        expect((await venues.GET(get("/venues"))).status).toBe(403);
    });

    it("lets a waiter's key sell a product out at one venue, and only a manager's key change the menu or a price", async () => {
        key("hospitality.use");
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { venueId: VENUE, available: false }), params(PRODUCT))).status).toBe(200);
        expect(state.lib.setAvailability).toHaveBeenCalledWith(PRODUCT, VENUE, false, USER);
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { available: false }), params(PRODUCT))).status).toBe(403);
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { price: 500 }), params(PRODUCT))).status).toBe(403);
        expect(state.lib.setMenuPrice).not.toHaveBeenCalled();
    });

    it("asks a key over its budget to wait, per key and kind", async () => {
        state.limited.add("hospitality.api.write:key-1");
        const answer = await movements.POST(send("POST", "/stock/movements", { id: MOVE, venueId: VENUE, itemId: ITEM, kind: "purchase", quantity: 1000 }));
        expect(answer.status).toBe(429);
        expect(answer.headers.get("retry-after")).toBe("30");
        expect((await error(answer)).code).toBe("rate_limited");
        expect(state.lib.recordMovement).not.toHaveBeenCalled();
        // Reads have their own budget.
        expect((await venues.GET(get("/venues"))).status).toBe(200);
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.api.read:key-1", 240, 60_000);
        state.limited.add("hospitality.api.read:key-1");
        expect((await venues.GET(get("/venues"))).status).toBe(429);
    });
});

describe("input", () => {
    it("holds take to the list's cap and passes the default", async () => {
        await orders.GET(get("/orders"));
        expect(state.lib.readOrderPage).toHaveBeenCalledWith(expect.objectContaining({ take: 50, after: null }));
        expect((await orders.GET(get("/orders?take=200"))).status).toBe(200);
        const over = await orders.GET(get("/orders?take=201"));
        expect(over.status).toBe(400);
        expect(await error(over)).toEqual({ code: "invalid", message: 't:api.invalid{"field":"take"}' });
        expect((await invoices.GET(get("/invoices?take=101"))).status).toBe(400);
        expect((await customers.GET(get(`/customers?venueId=${VENUE}&take=101`))).status).toBe(400);
    });

    it("refuses a cursor it did not write, a status it does not know and a date that is not one", async () => {
        expect((await orders.GET(get("/orders?cursor=abc"))).status).toBe(400);
        expect((await orders.GET(get("/orders?status=eaten"))).status).toBe(400);
        expect((await orders.GET(get("/orders?updatedSince=yesterday"))).status).toBe(400);
        expect(state.lib.readOrderPage).not.toHaveBeenCalled();
        const cursor = encodeCursor({ t: "2026-11-30T10:00:00.000Z", i: PRODUCT });
        await orders.GET(get(`/orders?cursor=${cursor}&updatedSince=2026-11-30T00:00:00Z&status=paid`));
        expect(state.lib.readOrderPage).toHaveBeenCalledWith(expect.objectContaining({ after: { t: "2026-11-30T10:00:00.000Z", i: PRODUCT }, status: "paid", updatedSince: "2026-11-30T00:00:00Z" }));
    });

    it("refuses a body that is not JSON, too large, or breaks the screen's own rules", async () => {
        expect((await movements.POST(send("POST", "/stock/movements", "{nope"))).status).toBe(400);
        expect((await movements.POST(send("POST", "/stock/movements", { id: MOVE, venueId: VENUE, itemId: ITEM, kind: "purchase", quantity: 1, reason: "x".repeat(70_000) }))).status).toBe(400);
        const waste = await movements.POST(send("POST", "/stock/movements", { id: MOVE, venueId: VENUE, itemId: ITEM, kind: "waste", quantity: 1 }));
        expect(waste.status).toBe(400);
        expect(await error(waste)).toEqual({ code: "invalid", message: 't:api.invalid{"field":"reason"}' });
        expect((await movements.POST(send("POST", "/stock/movements", { id: MOVE, venueId: VENUE, itemId: ITEM, kind: "sale", quantity: 1 }))).status).toBe(400);
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { price: -1 }), params(PRODUCT))).status).toBe(400);
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { name: "x" }), params(PRODUCT))).status).toBe(400);
        expect(state.lib.recordMovement).not.toHaveBeenCalled();
    });
});

describe("venues", () => {
    it("answers 404 for a venue id that is none, never another venue's data", async () => {
        const unknown = "0196f1d2-0000-7000-8000-0000000000dd";
        expect((await orders.GET(get(`/orders?venueId=${unknown}`))).status).toBe(404);
        expect((await customers.GET(get(`/customers?venueId=${unknown}`))).status).toBe(404);
        expect(state.lib.readOrderPage).not.toHaveBeenCalled();
        expect(state.lib.readCustomers).not.toHaveBeenCalled();
        // The menu falls back to the first venue on the screens; the API never does.
        state.lib.readMenu.mockResolvedValue({ venueId: VENUE, venues: [{ id: VENUE, name: "Bar", currency: "EUR", pricesIncludeTax: true }], categories: [], products: [] });
        const answer = await menu.GET(get(`/menu?venueId=${unknown}`));
        expect(answer.status).toBe(404);
        expect((await error(answer)).code).toBe("not_found");
    });

    it("passes the venue asked for and nothing broader", async () => {
        await orders.GET(get(`/orders?venueId=${OTHER}`));
        expect(state.lib.readOrderPage).toHaveBeenCalledWith(expect.objectContaining({ venueId: OTHER }));
    });

    it("hands the menu out in pages, with the venue's prices and availability", async () => {
        const product = (n: number) => ({ id: `0196f1d2-0000-7000-8000-00000000010${n}`, categoryId: "c", name: `P${n}`, description: "", price: 100 * n, menuPrice: 100, taxRateBp: 1000, taxClass: null, allergens: ["milk"], sku: null, imageUrl: null, modifiers: [], available: n !== 2, sold: 9, ownTaxRateBp: 1000, station: null });
        state.lib.readMenu.mockResolvedValue({ venueId: VENUE, venues: [{ id: VENUE, name: "Bar", currency: "EUR", pricesIncludeTax: true, staffMode: "none" }], categories: [{ id: "c", name: "Drinks", color: "sky", station: "bar" }], products: [product(1), product(2), product(3)] });
        const first = (await (await menu.GET(get(`/menu?venueId=${VENUE}&take=2`))).json()) as { venue: Record<string, unknown>; data: Array<Record<string, unknown>>; nextCursor: string };
        expect(first.venue).toEqual({ id: VENUE, name: "Bar", currency: "EUR", pricesIncludeTax: true });
        expect(first.data.map((p) => p.name)).toEqual(["P1", "P2"]);
        expect(first.data[1]).toMatchObject({ available: false, price: 200, allergens: ["milk"] });
        expect(first.data[0]?.sold).toBeUndefined();
        const second = (await (await menu.GET(get(`/menu?venueId=${VENUE}&take=2&cursor=${first.nextCursor}`))).json()) as { data: Array<Record<string, unknown>>; nextCursor: string | null };
        expect(second.data.map((p) => p.name)).toEqual(["P3"]);
        expect(second.nextCursor).toBeNull();
        expect((await menu.GET(get(`/menu?take=501`))).status).toBe(400);
    });
});

describe("writes", () => {
    const move = { id: MOVE, venueId: VENUE, itemId: ITEM, kind: "adjustment", quantity: -250, reason: "Recount" };

    it("records a stock movement once by the caller's id, as the screen does", async () => {
        const first = await movements.POST(send("POST", "/stock/movements", move));
        expect(first.status).toBe(201);
        await expect(first.json()).resolves.toEqual({ id: MOVE, created: true });
        expect(state.lib.recordMovement).toHaveBeenCalledWith(expect.objectContaining({ id: MOVE, kind: "adjust", quantity: -250, reason: "Recount", unitCost: null }), { id: USER, name: "Owner" });
        state.movement = { venueId: VENUE, itemId: ITEM };
        const again = await movements.POST(send("POST", "/stock/movements", move));
        expect(again.status).toBe(200);
        await expect(again.json()).resolves.toEqual({ id: MOVE, created: false });
        expect(state.lib.recordMovement).toHaveBeenCalledTimes(1);
    });

    it("refuses an id already used for another venue or item", async () => {
        state.movement = { venueId: OTHER, itemId: ITEM };
        const answer = await movements.POST(send("POST", "/stock/movements", move));
        expect(answer.status).toBe(409);
        expect((await error(answer)).code).toBe("conflict");
        expect(state.lib.recordMovement).not.toHaveBeenCalled();
    });

    it("takes a booking once by the caller's id, and never over another venue's", async () => {
        const booking = { id: BOOKING, venueId: VENUE, kind: "booking", name: "ana lópez", partySize: 4, at: "2026-12-24T20:30:00.000Z" };
        const first = await reservations.POST(send("POST", "/reservations", booking));
        expect(first.status).toBe(201);
        expect(state.lib.saveReservation).toHaveBeenCalledWith(expect.objectContaining({ id: BOOKING, name: "Ana López", phone: "", tableId: null }), { id: USER, name: "Owner" });
        state.lib.reservationVenue.mockResolvedValue(VENUE);
        const again = await reservations.POST(send("POST", "/reservations", booking));
        expect(again.status).toBe(200);
        await expect(again.json()).resolves.toEqual({ id: BOOKING, created: false });
        state.lib.reservationVenue.mockResolvedValue(OTHER);
        expect((await reservations.POST(send("POST", "/reservations", booking))).status).toBe(409);
        expect(state.lib.saveReservation).toHaveBeenCalledTimes(2);
        expect((await reservations.POST(send("POST", "/reservations", { ...booking, at: null }))).status).toBe(400);
    });

    it("changes a price from the one the caller saw, and says 409 when it moved", async () => {
        const answer = await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { price: 500, expectedPrice: 450 }), params(PRODUCT));
        expect(answer.status).toBe(200);
        expect(state.lib.setMenuPrice).toHaveBeenCalledWith(PRODUCT, 450, 500, { id: USER, name: "Owner" });
        const moved = await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { price: 500, expectedPrice: 400 }), params(PRODUCT));
        expect(moved.status).toBe(409);
        expect(await error(moved)).toEqual({ code: "conflict", message: "t:prices.moved" });
        expect(state.lib.setMenuPrice).toHaveBeenCalledTimes(1);
    });

    it("answers 404 for a product or venue that is none", async () => {
        state.product = null;
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { available: false, venueId: VENUE }), params(PRODUCT))).status).toBe(404);
        expect((await products.PATCH(send("PATCH", "/products/nope", { available: false, venueId: VENUE }), params("nope"))).status).toBe(404);
        state.product = { id: PRODUCT, price: 450, available: true };
        expect((await products.PATCH(send("PATCH", `/products/${PRODUCT}`, { available: false, venueId: "0196f1d2-0000-7000-8000-0000000000dd" }), params(PRODUCT))).status).toBe(404);
        expect(state.lib.setAvailability).not.toHaveBeenCalled();
    });
});

describe("answers", () => {
    it("keeps a refusal's meaning, in the owner's words", async () => {
        state.lib.recordMovement.mockRejectedValue(new Refusal("stock.itemGone"));
        const answer = await movements.POST(send("POST", "/stock/movements", { id: MOVE, venueId: VENUE, itemId: ITEM, kind: "purchase", quantity: 1000 }));
        expect(answer.status).toBe(404);
        expect(await error(answer)).toEqual({ code: "not_found", message: "t:stock.itemGone" });
    });

    it("never hands out what broke underneath", async () => {
        const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
        state.lib.readOrderPage.mockRejectedValue(new Error('relation "HospitalityOrder" does not exist at /srv/polaris'));
        const answer = await orders.GET(get("/orders"));
        expect(answer.status).toBe(500);
        const body = JSON.stringify(await answer.json());
        expect(body).not.toContain("HospitalityOrder");
        expect(body).toContain("t:api.failed");
        quiet.mockRestore();
    });

    it("answers 404 for an order that is none, and the order when it is", async () => {
        state.lib.readApiOrder.mockResolvedValue(null);
        expect((await order.GET(get(`/orders/${PRODUCT}`), params(PRODUCT))).status).toBe(404);
        expect((await order.GET(get("/orders/x"), params("x"))).status).toBe(404);
        state.lib.readApiOrder.mockResolvedValue({ id: PRODUCT, lines: [] });
        await expect((await order.GET(get(`/orders/${PRODUCT}`), params(PRODUCT))).json()).resolves.toEqual({ id: PRODUCT, lines: [] });
    });

    it("hands over a customer's contact data only with their consent", async () => {
        state.lib.readCustomers.mockResolvedValue({
            more: true,
            unit: null,
            customers: [
                { id: BOOKING, name: "Ana", phone: "+34600", email: "ana@example.test", note: "VIP", allergies: "nuts", marketingConsent: true, consentAt: null, code: "X", balance: null, visits: 2, spend: 100, lastVisit: null },
                { id: MOVE, name: "Bea", phone: "+34611", email: "bea@example.test", note: "", allergies: "", marketingConsent: false, consentAt: null, code: null, balance: null, visits: 1, spend: 50, lastVisit: null }
            ]
        });
        const body = (await (await customers.GET(get(`/customers?venueId=${VENUE}`))).json()) as { data: Array<Record<string, unknown>>; nextCursor: string };
        expect(body.data[0]).toMatchObject({ id: BOOKING, phone: "+34600", email: "ana@example.test" });
        expect(body.data[0]?.allergies).toBeUndefined();
        expect(body.data[1]).toEqual({ id: MOVE, name: "Bea", marketingConsent: false });
        expect(body.nextCursor).toBeTruthy();
        await customers.GET(get(`/customers?venueId=${VENUE}&cursor=${body.nextCursor}`));
        expect(state.lib.readCustomers).toHaveBeenLastCalledWith(VENUE, { query: "", take: 50, after: { name: "Bea", id: MOVE } });
    });

    it("reads the sales report over business days, for one venue or all of them", async () => {
        state.lib.readReport.mockResolvedValue({ venue: { id: VENUE }, totals: { sales: 1000 } });
        expect((await sales.GET(get(`/sales?venueId=${VENUE}&from=2026-11-01&to=2026-11-30`))).status).toBe(200);
        expect(state.lib.readReport).toHaveBeenCalledWith(expect.objectContaining({ venueId: VENUE, preset: "custom", from: "2026-11-01", to: "2026-11-30" }), expect.anything(), {});
        expect(state.rateLimit).toHaveBeenCalledWith("hospitality.api.report:key-1", 20, 60_000);
        expect((await sales.GET(get("/sales?from=2026-02-30"))).status).toBe(400);
        state.lib.readAllVenues.mockResolvedValue({ venues: [], currencies: [], mixed: false, left: 0, reports: [{ big: true }] });
        await expect((await sales.GET(get("/sales?all=true&preset=last7"))).json()).resolves.toEqual({ venues: [], currencies: [], mixed: false, left: 0 });
        key("hospitality.use");
        expect((await sales.GET(get("/sales"))).status).toBe(403);
    });

    it("reads stock a page at a time with the next cursor", async () => {
        state.lib.readItems.mockResolvedValue({ venue: { id: VENUE, name: "Bar", currency: "EUR" }, items: [{ id: ITEM, name: "Gin", onHand: 700 }], categories: [], value: 900, lowCount: 0, more: true });
        const body = (await (await items.GET(get(`/stock/items?venueId=${VENUE}&low=true`))).json()) as { nextCursor: string; data: unknown[] };
        expect(state.lib.readItems).toHaveBeenCalledWith(expect.objectContaining({ venueId: VENUE, low: true, take: 100, after: null }), {});
        await items.GET(get(`/stock/items?venueId=${VENUE}&cursor=${body.nextCursor}`));
        expect(state.lib.readItems).toHaveBeenLastCalledWith(expect.objectContaining({ after: ITEM }), {});
    });
});
