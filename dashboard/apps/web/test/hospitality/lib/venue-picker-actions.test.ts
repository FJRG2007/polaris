/**
 * The venue picker in the app bar asks the server for a page of venues and for
 * the venue the open screen is on. Both answer for the caller, never for the
 * address: a linked device only ever sees its own venue and is told it cannot
 * switch, a venue id that does not exist falls back to the first one the way
 * every screen's action does, input that is not a venue id is refused before
 * any read, and an account without Hospitality gets nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const id = (n: number) => `0190f0a0-0000-7000-8000-${String(n).padStart(12, "0")}`;
const A = id(1);
const B = id(2);
const GONE = id(999);

const state = vi.hoisted(() => ({
    cookie: null as string | null,
    signedIn: true,
    venues: [] as { id: string; name: string }[],
    reads: 0
}));

type Where = { id?: string | { in: string[] }; name?: { contains: string }; AND?: Where[] };

function matches(venue: { id: string; name: string }, where: Where | undefined): boolean {
    if (!where) return true;
    if (where.AND && !where.AND.every((part) => matches(venue, part))) return false;
    if (typeof where.id === "string" && venue.id !== where.id) return false;
    if (where.id && typeof where.id === "object" && !where.id.in.includes(venue.id)) return false;
    if (where.name && !venue.name.toLowerCase().includes(where.name.contains.toLowerCase())) return false;
    return true;
}

vi.mock("@polaris/db", () => ({
    prisma: {
        hospitalityVenue: {
            // The fake's list is already in the order the picker asks for.
            findMany: async (args: { where?: Where; take?: number; cursor?: { id: string }; skip?: number }) => {
                state.reads += 1;
                let rows = state.venues.filter((venue) => matches(venue, args.where));
                if (args.cursor) rows = rows.slice(rows.findIndex((venue) => venue.id === args.cursor!.id) + (args.skip ?? 0));
                return args.take ? rows.slice(0, args.take) : rows;
            },
            findUnique: async (args: { where: { id: string } }) => (state.reads++, state.venues.find((venue) => venue.id === args.where.id) ?? null),
            // An archived venue is never answered; none here are.
            findFirst: async (args: { where?: Where }) => (state.reads++, state.venues.find((venue) => matches(venue, args.where)) ?? null)
        }
    }
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (state.cookie ? { value: state.cookie } : undefined) }) }));
vi.mock("@polaris/app-host", () => ({
    host: {
        workspaceScope: { currentShelf: async () => ({ orgId: null, orgName: null }), orgAccess: async () => null },
        session: {
            requirePermission: async () => {
                if (!state.signedIn) throw new Error("forbidden");
                return { id: "user-1", name: "Ana" };
            }
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/devices", () => ({
    deviceFromToken: async (token: string) => (token === "till-b" ? { id: "dev-1", name: "Bar till", venueId: B, role: "pos", staff: null } : null)
}));

const { venueOptionsAction, venuePickAction } = await import("@polaris-app/hospitality/src/actions/venues");
const { VENUE_PAGE } = await import("@polaris-app/hospitality/src/lib/venue-picker");

beforeEach(() => {
    state.cookie = null;
    state.signedIn = true;
    state.venues = [
        { id: A, name: "Bar Centro" },
        { id: B, name: "Bar Playa" }
    ];
    state.reads = 0;
});

describe("the picker's list", () => {
    it("lists every venue for a person, a page at a time", async () => {
        state.venues = Array.from({ length: VENUE_PAGE + 5 }, (_, n) => ({ id: id(n + 1), name: `Branch ${n + 1}` }));
        const first = await venueOptionsAction({ query: "", cursor: null });
        if ("error" in first) throw new Error(first.error);
        expect(first.items).toHaveLength(VENUE_PAGE);
        expect(first.next).toBe(id(VENUE_PAGE));
        const second = await venueOptionsAction({ query: "", cursor: first.next });
        if ("error" in second) throw new Error(second.error);
        expect(second.items.map((venue) => venue.name)).toEqual(["Branch 51", "Branch 52", "Branch 53", "Branch 54", "Branch 55"]);
        expect(second.next).toBeNull();
    });

    it("searches on the server and names one by id", async () => {
        expect(await venueOptionsAction({ query: "  playa ", cursor: null })).toEqual({ items: [{ id: B, name: "Bar Playa" }], next: null });
        expect(await venueOptionsAction({ query: "", cursor: null, ids: [A] })).toEqual({ items: [{ id: A, name: "Bar Centro" }], next: null });
    });

    it("offers a linked device its own venue and nothing else, whatever it asks for", async () => {
        state.cookie = "till-b";
        expect(await venueOptionsAction({ query: "", cursor: null })).toEqual({ items: [{ id: B, name: "Bar Playa" }], next: null });
        expect(await venueOptionsAction({ query: "", cursor: null, ids: [A] })).toEqual({ items: [], next: null });
    });

    it("refuses what is not a venue id before reading anything", async () => {
        expect(await venueOptionsAction({ query: "", cursor: "1 OR 1=1" })).toEqual({ error: "errors.checkInput" });
        expect(await venueOptionsAction({ query: "", cursor: null, ids: ["../../etc"] })).toEqual({ error: "errors.checkInput" });
        expect(await venueOptionsAction({ query: "x".repeat(81), cursor: null })).toEqual({ error: "errors.checkInput" });
        expect(state.reads).toBe(0);
    });

    it("answers somebody who cannot use Hospitality with no list", async () => {
        state.signedIn = false;
        expect(await venueOptionsAction({ query: "", cursor: null })).toEqual({ error: "errors.generic" });
        expect(state.reads).toBe(0);
    });
});

describe("the venue the open screen is on", () => {
    it("is the one asked for when it exists", async () => {
        expect(await venuePickAction({ venueId: B })).toEqual({ ok: true, venue: { id: B, name: "Bar Playa" }, locked: false });
    });

    it("is the first venue when the address names none, or one that is gone", async () => {
        expect(await venuePickAction({ venueId: null })).toEqual({ ok: true, venue: { id: A, name: "Bar Centro" }, locked: false });
        expect(await venuePickAction({ venueId: GONE })).toEqual({ ok: true, venue: { id: A, name: "Bar Centro" }, locked: false });
    });

    it("is a linked device's own venue, locked, whatever the address asks for", async () => {
        state.cookie = "till-b";
        expect(await venuePickAction({ venueId: A })).toEqual({ ok: true, venue: { id: B, name: "Bar Playa" }, locked: true });
        expect(await venuePickAction({ venueId: null })).toEqual({ ok: true, venue: { id: B, name: "Bar Playa" }, locked: true });
    });

    it("refuses an address that is not a venue id, and a caller without Hospitality", async () => {
        expect(await venuePickAction({ venueId: "../../etc" })).toEqual({ ok: false, error: "errors.checkInput" });
        state.signedIn = false;
        expect(await venuePickAction({ venueId: A })).toEqual({ ok: false, error: "errors.generic" });
        expect(state.reads).toBe(0);
    });

    it("is null when there is no venue yet", async () => {
        state.venues = [];
        expect(await venuePickAction({ venueId: null })).toEqual({ ok: true, venue: null, locked: false });
    });
});
