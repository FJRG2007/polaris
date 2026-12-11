// @vitest-environment jsdom
/**
 * The service floor of a venue with several rooms: the switcher shows every
 * room in its order, each room draws only its own tables, and a table's open
 * check shows on the room that table is in. A manager's Edit floor offers the
 * room tools; a waiter never sees them. `?floor=edit` (the price areas' link)
 * opens Edit floor for a manager, and a venue with no room offers Add room.
 */

import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const VENUE = "0196f1d2-0000-7000-8000-00000000e001";

const state = vi.hoisted(() => ({ service: null as unknown, params: new URLSearchParams() }));

vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) },
        imageCropper: { ImageCropDialog: () => null },
        filePicker: { useChooseFiles: () => () => undefined }
    }
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => state.params, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    useHospitalityLocale: () => "en-US",
    readCache: () => null,
    writeCache: () => undefined,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: () => undefined, useHospitalityMode: () => ["standard", () => undefined] }));
vi.mock("@polaris-app/hospitality/src/screens/station-messages", () => ({ useFloorMessages: () => [[], () => undefined], MessageStrip: () => null, MessageButton: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/guest-requests", () => ({ GuestRequests: () => null, waitingTables: () => new Set() }));
vi.mock("@polaris-app/hospitality/src/actions/orders", () => ({
    readServiceScreenAction: vi.fn(async () => ({ ok: true, menu: { venueId: state.service ? VENUE : VENUE, venues: [{ id: VENUE, currency: "EUR" }] }, service: state.service, me: null }))
}));
vi.mock("@polaris-app/hospitality/src/actions/rooms", () => ({ addRoomAction: vi.fn(), orderRoomsAction: vi.fn(), deleteRoomAction: vi.fn() }));

const { ServiceScreen } = await import("@polaris-app/hospitality/src/screens/service-screen");

afterEach(cleanup);

const table = (id: string, roomId: string, name: string, x: number) => ({ id, roomId, name, x, y: 1, width: 2, height: 2, shape: "square", seats: 4, dirtySince: null });
const order = (tableId: string) => ({
    id: `o-${tableId}`, tableId, label: "", status: "open", covers: 3, waiterName: "Ana", waiterId: null, note: "", openedAt: new Date().toISOString(),
    discount: null, lines: [], totals: { total: 1250 }, paid: 0, paidLineIds: [], version: 0, updatedByName: "", pickupNo: null, channel: "table", readyAt: null
});
const service = (rooms: unknown[], orders: unknown[] = []) => ({ rooms, orders, pickups: [], areas: [], deliveryTerms: null, manualOffers: [], offerCodes: false });

const rooms = [
    { id: "dining", name: "Sala", areaId: null, tables: [table("t1", "dining", "1", 1), table("t2", "dining", "2", 5)] },
    { id: "terrace", name: "Terraza", areaId: null, tables: [table("t3", "terrace", "T1", 1)] },
    { id: "bar", name: "Barra", areaId: null, tables: [] }
];

/** The table marks drawn on the plan, by their accessible names. */
const marks = () => screen.getAllByRole("button").filter((b) => b.tagName.toLowerCase() === "g").map((b) => b.getAttribute("aria-label") ?? "");

describe("hospitality service floor with several rooms", () => {
    beforeEach(() => {
        state.params = new URLSearchParams();
        state.service = service(rooms, [order("t3")]);
    });

    it("switches between every room, each with its own tables and checks", async () => {
        render(<ServiceScreen manager={false} />);
        const switcher = await screen.findByRole("group", { name: "floor.rooms" });
        expect(within(switcher).getAllByRole("button").map((b) => b.textContent)).toEqual(["Sala", "Terraza", "Barra"]);
        expect(marks()).toHaveLength(2);
        expect(marks().every((m) => m.includes("floor.state.free"))).toBe(true);
        fireEvent.click(within(switcher).getByRole("button", { name: "Terraza" }));
        await waitFor(() => expect(marks()).toHaveLength(1));
        expect(marks()[0]).toContain("Ana");
        expect(within(switcher).getByRole("button", { name: "Terraza" }).getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(within(switcher).getByRole("button", { name: "Barra" }));
        expect(await screen.findByText("floor.emptyRoom")).toBeTruthy();
        // A waiter is not offered the floor's editing.
        expect(screen.queryByRole("button", { name: /floor.edit/ })).toBeNull();
    });

    it("gives a manager the room tools in Edit floor, and opens it from ?floor=edit", async () => {
        state.params = new URLSearchParams("floor=edit");
        render(<ServiceScreen manager />);
        expect(await screen.findByRole("button", { name: /floor.addRoom/ })).toBeTruthy();
        expect(screen.getByRole("button", { name: /floor.deleteRoom/ })).toBeTruthy();
        expect(screen.getByLabelText("floor.roomName")).toBeTruthy();
    });

    it("offers a manager Add room when the venue has none", async () => {
        state.service = service([]);
        render(<ServiceScreen manager />);
        expect(await screen.findByText("floor.noRooms")).toBeTruthy();
        expect(screen.getByRole("button", { name: /floor.addRoom/ })).toBeTruthy();
    });
});
