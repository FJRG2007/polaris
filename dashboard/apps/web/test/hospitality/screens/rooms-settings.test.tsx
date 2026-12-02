// @vitest-environment jsdom
/**
 * The Rooms settings page as a manager uses it: a room switched to a bar or
 * closed shows at once and is put back when the server refuses; the move
 * dialog sends nothing until Review, shows what goes and what stops it, and
 * refuses Move while a check is open; a move in the list is undone in a tap.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const say = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key;

const state = vi.hoisted(() => ({
    toasts: [] as Array<{ title: string; body?: string }>,
    saved: [] as Array<Record<string, unknown>>,
    refuse: false,
    previews: [] as Array<Record<string, unknown>>,
    moved: [] as Array<Record<string, unknown>>,
    undone: [] as string[],
    blocked: false,
    merge: false,
    archived: [] as string[],
    pushed: [] as string[]
}));

vi.mock("next/navigation", () => ({
    usePathname: () => "/hospitality/settings/rooms",
    useRouter: () => ({ push: (href: string) => state.pushed.push(href) })
}));

vi.mock("@polaris/app-host/client", async () => {
    const { createDisplayFormat, DISPLAY_DEFAULTS } = await import("@polaris/core");
    const known: Record<string, unknown> = {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        i18nProvider: { useClient: () => "browser", useLocale: () => "en-US" }
    };
    const nothing = () => null;
    const piece = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : nothing) });
    return {
        hostUi: new Proxy(known, {
            get: (target, key) =>
                key in target ? target[key as string] : key === "then" ? undefined : piece
        })
    };
});
vi.mock("@polaris/ui", async (load) => ({
    ...(await load<object>()),
    useToast: () => ({
        show: (toast: { title: string; body?: string }) => state.toasts.push(toast)
    })
}));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => say,
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean; error?: string }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error(answer.error ?? "refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({
    useHospitalityLive: () => undefined
}));

const TERRACE = "0196f1d2-0000-7000-8000-000000000012";
const room = {
    id: TERRACE,
    name: "Terraza",
    areaId: null,
    areaName: "",
    tables: 6,
    service: "",
    closed: false,
    seasonFrom: null,
    seasonTo: null,
    openNow: true
};

vi.mock("@polaris-app/hospitality/src/actions/venue-moves", () => ({
    readRoomsSettingsAction: async () => ({
        ok: true,
        view: {
            rooms: [room],
            venues: [{ id: "0196f1d2-0000-7000-8000-000000000002", name: "Bar Centro" }],
            venueFreesAtOnce: false
        },
        moves: [
            {
                id: "move-1",
                at: "2026-12-01T10:00:00.000Z",
                byName: "Marta",
                fromVenueId: "v",
                fromName: "Casa Pepe",
                toVenueId: "w",
                toName: "Bar Centro",
                createdVenue: false,
                rooms: ["Patio"],
                merge: false,
                undoneAt: null,
                undoable: true
            }
        ]
    }),
    setRoomSettingsAction: async (input: Record<string, unknown>) => {
        state.saved.push(input);
        return state.refuse ? { ok: false, error: "nope" } : { ok: true };
    },
    previewMoveRoomsAction: async (input: Record<string, unknown>) => {
        state.previews.push(input);
        return {
            ok: true,
            preview: {
                plan: {
                    roomIds: [TERRACE],
                    staff: [],
                    devices: [],
                    merge: state.merge,
                    stationsStaying: [],
                    blockers: state.blocked
                        ? [{ kind: "liveCheck", room: "Terraza", table: "T2" }]
                        : []
                },
                rooms: [{ id: TERRACE, name: "Terraza", tables: 6 }],
                areas: [],
                stations: [{ id: "s", name: "Barra terraza" }],
                staff: [],
                devices: [],
                bookings: 2,
                priceChanges: 0,
                seriesClash: null
            }
        };
    },
    moveRoomsAction: async (input: Record<string, unknown>) => (
        state.moved.push(input),
        { ok: true, venueId: "0196f1d2-0000-7000-8000-000000000002" }
    ),
    archiveVenueAction: async (input: { venueId: string }) => (
        state.archived.push(input.venueId),
        { ok: true }
    ),
    unarchiveVenueAction: async () => ({ ok: true }),
    undoMoveRoomsAction: async (input: { moveId: string }) => (
        state.undone.push(input.moveId),
        { ok: true }
    )
}));

const { RoomsPanel } = await import("@polaris-app/hospitality/src/screens/rooms-settings");

beforeEach(() => {
    Object.assign(state, {
        toasts: [],
        saved: [],
        refuse: false,
        previews: [],
        moved: [],
        undone: [],
        blocked: false,
        merge: false,
        archived: [],
        pushed: []
    });
});
afterEach(cleanup);

describe("the Rooms settings page", () => {
    it("makes a room a bar at once, and puts the switch back when the server refuses closing it", async () => {
        render(<RoomsPanel venueId="v" venueName="Casa Pepe" />);
        await screen.findByText("Terraza");
        state.refuse = true;
        const open = screen.getByRole("switch", { name: "roomsPage.open" });
        fireEvent.click(open);
        await waitFor(() => expect(state.saved).toHaveLength(1));
        expect(state.saved[0]).toMatchObject({ roomId: TERRACE, closed: true });
        await waitFor(() =>
            expect(state.toasts.some((t) => t.title === "errors.saveFailed")).toBe(true)
        );
        await waitFor(() =>
            expect(
                screen.getByRole("switch", { name: "roomsPage.open" }).getAttribute("aria-checked")
            ).toBe("true")
        );
    });

    it("turns a season on with both days, so it is sent whole", async () => {
        render(<RoomsPanel venueId="v" venueName="Casa Pepe" />);
        await screen.findByText("Terraza");
        fireEvent.click(screen.getByRole("switch", { name: "roomsPage.season" }));
        await waitFor(() => expect(state.saved).toHaveLength(1));
        expect(state.saved[0]).toMatchObject({ seasonFrom: "06-01", seasonTo: "09-30" });
    });

    it("moves a room only after the review, and not while a check is open there", async () => {
        render(<RoomsPanel venueId="v" venueName="Casa Pepe" />);
        await screen.findByText("Terraza");
        fireEvent.click(screen.getByRole("button", { name: "roomsPage.move" }));
        const dialog = await screen.findByRole("dialog");
        // A new venue needs its name and series before Review.
        const review = within(dialog).getByRole("button", { name: "moves.review" });
        expect((review as HTMLButtonElement).disabled).toBe(true);
        const inputs = within(dialog).getAllByRole("textbox");
        fireEvent.change(inputs[0]!, { target: { value: "Terraza Sur" } });
        fireEvent.change(inputs[4]!, { target: { value: "ts" } });
        fireEvent.change(inputs[5]!, { target: { value: "fs" } });
        expect((review as HTMLButtonElement).disabled).toBe(false);
        state.blocked = true;
        fireEvent.click(review);
        await within(dialog).findByText("moves.blockLiveCheck:Terraza,T2");
        expect(
            (within(dialog).getByRole("button", { name: "moves.confirm" }) as HTMLButtonElement)
                .disabled
        ).toBe(true);
        expect(state.previews[0]).toMatchObject({
            roomIds: [TERRACE],
            target: {
                kind: "new",
                venue: { name: "Terraza Sur", ticketPrefix: "TS", invoicePrefix: "FS" }
            }
        });
        expect(state.moved).toHaveLength(0);

        state.blocked = false;
        fireEvent.click(within(dialog).getByRole("button", { name: "moves.back" }));
        fireEvent.click(within(dialog).getByRole("button", { name: "moves.review" }));
        await within(dialog).findByText("moves.stationMoves:Barra terraza");
        fireEvent.click(within(dialog).getByRole("button", { name: "moves.confirm" }));
        await waitFor(() => expect(state.moved).toHaveLength(1));
        expect(state.toasts.map((t) => t.title)).toContain("moves.moved:Terraza Sur");
    });

    it("undoes a move from the list in one tap", async () => {
        render(<RoomsPanel venueId="v" venueName="Casa Pepe" />);
        fireEvent.click(await screen.findByRole("button", { name: "moves.undo" }));
        await waitFor(() => expect(state.undone).toEqual(["move-1"]));
        expect(state.toasts.map((t) => t.title)).toContain("moves.undone");
    });

    it("offers to archive the venue a merge left empty, and moves the page to the venue the rooms went to", async () => {
        state.merge = true;
        render(<RoomsPanel venueId="0196f1d2-0000-7000-8000-000000000001" venueName="Casa Pepe" />);
        await screen.findByText("Terraza");
        fireEvent.click(screen.getByRole("button", { name: "roomsPage.move" }));
        const dialog = await screen.findByRole("dialog");
        // What the move is decided by is the server's review; here it answers a merge.
        const inputs = within(dialog).getAllByRole("textbox");
        fireEvent.change(inputs[0]!, { target: { value: "Bar Centro" } });
        fireEvent.change(inputs[4]!, { target: { value: "bc" } });
        fireEvent.change(inputs[5]!, { target: { value: "fb" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "moves.review" }));
        fireEvent.click(await within(dialog).findByRole("button", { name: "moves.confirm" }));
        const offer = await screen.findByRole("dialog", {
            name: "venues.archiveOfferTitle:Casa Pepe"
        });
        fireEvent.click(within(offer).getByRole("button", { name: "venues.archive" }));
        await waitFor(() =>
            expect(state.archived).toEqual(["0196f1d2-0000-7000-8000-000000000001"])
        );
        await waitFor(() =>
            expect(state.pushed[0]).toContain("venue=0196f1d2-0000-7000-8000-000000000002")
        );
    });
});
