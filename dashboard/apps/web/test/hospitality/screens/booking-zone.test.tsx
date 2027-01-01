// @vitest-environment jsdom
/** The host stand reads and types booking times on the venue's clock, whatever zone the device is in. */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@polaris-app/hospitality/src/actions/reservations", () => ({
    readReservationsAction: vi.fn(async () => ({
        ok: true,
        venueId: "0196f1d2-0000-7000-8000-0000000000a1",
        // Ahead of every test machine's zone: 20:00 UTC is 05:00 the next day there.
        zone: "Asia/Tokyo",
        tables: [],
        busy: [],
        rooms: [],
        list: [
            {
                id: "0196f1d2-0000-7000-8000-0000000000b1", kind: "booking", status: "booked", name: "Kei", phone: "", partySize: 2, note: "",
                at: "2029-01-13T20:00:00.000Z", tableId: null, roomId: null, quotedMinutes: null, createdAt: "2029-01-01T00:00:00.000Z", seatedAt: null, orderId: null
            }
        ]
    })),
    saveReservationAction: save,
    setReservationStatusAction: vi.fn(),
    seatReservationAction: vi.fn()
}));
vi.mock("@polaris/app-host/client", async () => {
    const { createDisplayFormat, DISPLAY_DEFAULTS } = await import("@polaris/core");
    const format = createDisplayFormat(DISPLAY_DEFAULTS);
    return { hostUi: { displayFormat: { useDisplayFormat: () => format }, runAction: { runAction: async (call: () => Promise<unknown>) => call() }, i18nProvider: { useLocale: () => "en-US", useClient: () => undefined } } };
});
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({ useHospitalityLive: vi.fn() }));

const { ReservationsScreen } = await import("@polaris-app/hospitality/src/screens/reservations-screen");

afterEach(cleanup);

describe("booking times on the stand", () => {
    it("shows the venue's time and saves what is typed as the venue's time", async () => {
        render(<ReservationsScreen />);
        expect(await screen.findByText(/05:00|5:00/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /edit/i }));
        fireEvent.change(screen.getByDisplayValue("Kei"), { target: { value: "Kei Sato" } });
        fireEvent.click(screen.getByRole("button", { name: /^save/i }));
        expect(save).toHaveBeenCalledWith(expect.objectContaining({ at: "2029-01-13T20:00:00.000Z" }));
    });
});
