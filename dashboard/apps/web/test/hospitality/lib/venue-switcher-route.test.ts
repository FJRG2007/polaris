/**
 * BUG-0194: the venue switcher's list, and the server holding every screen to
 * a venue the caller may act on. The `?venue=` a browser sends is a request,
 * never a grant: a linked device is held to its own venue whatever it sends
 * and is offered no switcher, making a venue is a manager's, and an account
 * that cannot use Hospitality gets no list at all.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const A = "0190f0a0-0000-7000-8000-00000000000a";
const B = "0190f0a0-0000-7000-8000-00000000000b";

const state = vi.hoisted(() => ({
    cookie: null as string | null,
    signedIn: true,
    manager: true,
    resolved: [] as (string | null)[],
    menus: [] as (string | null)[],
    created: [] as unknown[]
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (state.cookie ? { value: state.cookie } : undefined) }) }));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requirePermission: async (permission: string) => {
                if (!state.signedIn || (permission === "hospitality.manage" && !state.manager)) throw new Error("forbidden");
                return { id: "user-1", name: "Ana" };
            },
            sessionCan: async (_user: unknown, permission: string) => permission === "hospitality.manage" && state.manager
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/devices", () => ({
    deviceFromToken: async (token: string) => (token === "device-a" ? { id: "dev-1", name: "Kitchen screen", venueId: A, role: "kds", staff: null } : null)
}));
vi.mock("@polaris-app/hospitality/src/lib/catalog", () => ({
    listVenues: async () => [
        { id: A, name: "Bar Centro" },
        { id: B, name: "Bar Playa" }
    ],
    resolveVenue: async (venueId: string | null) => {
        state.resolved.push(venueId);
        return venueId ? { id: venueId, currency: "EUR", cashRoundingCents: 0, country: "ES", tenders: [], tipsEnabled: false, tipPercents: [] } : null;
    },
    readMenu: async (venueId: string | null) => (state.menus.push(venueId), { venueId, venues: [] }),
    createVenue: async (input: unknown) => (state.created.push(input), B)
}));
vi.mock("@polaris-app/hospitality/src/lib/kitchen-pass", () => ({ readPass: async () => [] }));
vi.mock("@polaris-app/hospitality/src/lib/kitchen-messages", () => ({ readMessages: async () => [] }));
vi.mock("@polaris-app/hospitality/src/lib/stations", () => ({ loadStations: async () => [], passStepOf: async () => true }));

const { GET } = await import("@polaris-app/hospitality/src/routes/api/hospitality/venue-switcher/route");
const { readMenuAction, createVenueAction } = await import("@polaris-app/hospitality/src/actions/catalog");
const { readPassScreenAction } = await import("@polaris-app/hospitality/src/actions/kitchen");

beforeEach(() => {
    state.cookie = null;
    state.signedIn = true;
    state.manager = true;
    state.resolved = [];
    state.menus = [];
    state.created = [];
});

describe("the venue switcher's list", () => {
    it("lists every venue for a manager, with where to make another and the key the pick is kept under", async () => {
        const body = await (await GET()).json();
        expect(body).toEqual({
            locked: false,
            items: [
                { id: A, name: "Bar Centro" },
                { id: B, name: "Bar Playa" }
            ],
            remember: "hospitality:venue:user-1",
            create: "new=venue"
        });
    });

    it("offers a waiter the venues and no way to make one", async () => {
        state.manager = false;
        const body = await (await GET()).json();
        expect(body.items).toHaveLength(2);
        expect(body.create).toBeNull();
    });

    it("locks a linked device to its venue: no list, no switch", async () => {
        state.cookie = "device-a";
        const body = await (await GET()).json();
        expect(body).toMatchObject({ locked: true, items: [], create: null });
    });

    it("answers somebody who cannot use Hospitality with nothing", async () => {
        state.signedIn = false;
        const response = await GET();
        expect(response.status).toBe(403);
    });
});

describe("the server decides the venue, not the address", () => {
    it("works on the venue a person picked", async () => {
        await readPassScreenAction({ venueId: B });
        expect(state.resolved).toEqual([B]);
        await readMenuAction({ venueId: B });
        expect(state.menus).toEqual([B]);
    });

    it("keeps a linked device on its own venue whatever venue it asks for", async () => {
        state.cookie = "device-a";
        const pass = await readPassScreenAction({ venueId: B });
        expect(pass.ok).toBe(true);
        expect(state.resolved).toEqual([A]);
        // Asking for another venue's menu by name is refused outright.
        const menu = await readMenuAction({ venueId: B });
        expect(menu).toMatchObject({ ok: false, error: "orders.gone" });
        expect(state.menus).toEqual([]);
    });

    it("refuses a venue id that is not one before any work", async () => {
        const menu = await readMenuAction({ venueId: "../../etc" });
        expect(menu.ok).toBe(false);
        expect(state.menus).toEqual([]);
    });

    it("lets only a manager make a venue - never a waiter, never a device", async () => {
        state.manager = false;
        expect((await createVenueAction({ name: "Bar Playa", country: "ES" })).ok).toBe(false);
        state.cookie = "device-a";
        expect((await createVenueAction({ name: "Bar Playa", country: "ES" })).ok).toBe(false);
        expect(state.created).toEqual([]);
        state.cookie = null;
        state.manager = true;
        expect(await createVenueAction({ name: "  Bar Playa ", country: "es" })).toMatchObject({ ok: true, id: B });
        expect(state.created).toEqual([{ name: "Bar Playa", country: "ES", room: "setup.sampleRoom" }]);
        expect((await createVenueAction({ name: "   ", country: "ES" })).ok).toBe(false);
    });
});
