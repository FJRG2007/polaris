// @vitest-environment jsdom

/** The devices screen as cards, through the whole screen with its actions replaced. */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

function device(overrides: Partial<DeviceView>): DeviceView {
    return {
        id: "device-1",
        vendor: "tuya",
        kind: "outlet",
        name: "Desk lamp",
        zone: "",
        placeId: "place-1",
        model: "",
        firmware: "",
        state: "off",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        controllable: true,
        reading: null,
        stateAt: null,
        ...overrides
    };
}

/** One connected account: the list is only drawn once something is connected. */
const ACCOUNT = {
    id: "account-1",
    brand: "Tuya",
    connection: "tuya-app",
    connectionLabel: "Smart Life / Tuya Smart app",
    label: "Home",
    status: "ok",
    statusNote: "",
    lastSyncedAt: null,
    settings: {},
    deviceCount: 1
};

let listed: DeviceView[] = [];
/** The pending answer to the last press, settled by the test. */
let answer: (value: { device?: DeviceView; error?: string }) => void = () => undefined;
const pressed: [string, string][] = [];

import { pagedDevices } from "./support/paged-devices";

vi.mock("next/navigation", async (original) => ({
    ...(await original<typeof import("next/navigation")>()),
    useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined })
}));

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    listRoomsAction: async () => ({ rooms: [] }),
    listFavoritesAction: async () => ({ keys: [] }),
    setFavoriteAction: async () => ({ error: "That could not be saved." }),
    listPlaceHardwareAction: async () => ({ hardware: [] }),
    readingHistoryAction: async (input: { measure: string; range: string }) => ({
        history: { ...input, from: 0, to: 0, points: [], stats: null }
    }),
    devicePageAction: async (ask: unknown) => pagedDevices(ask, listed, [ACCOUNT]),
    listLightGroupsAction: async () => ({ groups: [] }),
    syncDevicesAction: async () => ({}),
    deviceHistoryAction: async () => ({ events: [] }),
    deviceUsageAction: async () => ({ used: [] }),
    operateDeviceAction: (id: string, action: string) => {
        pressed.push([id, action]);
        return new Promise((resolve) => {
            answer = resolve;
        });
    }
}));

const { DevicesView } = await import("@polaris-app/places/src/screens/devices/devices-view");

let renders = 0;

afterEach(() => {
    cleanup();
    pressed.length = 0;
});

async function drawn(devices: DeviceView[], canControl = true, locale?: "es-ES") {
    listed = devices;
    render(
        withMessages(
            <DevicesView
                places={[]}
                placeId="place-1"
                // Its own per render: what one test drew must not be the cached
                // screen the next one opens on.
                cacheKey={`test-${(renders += 1)}`}
                canControl={canControl}
                canManage={false}
            />,
            locale
        )
    );
    await screen.findAllByRole("listitem");
}

describe("the cards", () => {
    it("draws the gangs of a wall switch as one card, a toggle each", async () => {
        await drawn([
            device({ id: "a", name: "Hall left", kind: "switch", unit: "u1" }),
            device({ id: "b", name: "Hall right", kind: "switch", unit: "u1", state: "on" })
        ]);
        expect(screen.getAllByRole("listitem")).toHaveLength(1);
        // One is lit, so the card reads on.
        const all = screen.getByRole("switch", { name: "Turn all of Hall on or off" });
        expect(all.getAttribute("aria-checked")).toBe("true");
        fireEvent.click(screen.getByRole("switch", { name: "Turn Hall right on or off" }));
        expect(pressed).toEqual([["b", "turn-off"]]);
    });

    it("says why each toggle of a unit is off limits", async () => {
        await drawn([
            device({ id: "a", name: "Hall left", kind: "switch", unit: "u1", online: false }),
            device({ id: "b", name: "Hall right", kind: "switch", unit: "u1" })
        ]);
        const left = screen.getByRole("switch", { name: "Turn Hall left on or off" });
        expect(left.hasAttribute("disabled")).toBe(true);
        const reason = document.getElementById(left.getAttribute("aria-describedby") ?? "");
        expect(reason?.textContent).toBeTruthy();
        const right = screen.getByRole("switch", { name: "Turn Hall right on or off" });
        expect(right.hasAttribute("aria-describedby")).toBe(false);
    });

    it("lists two gangs of one name apart in the menu", async () => {
        const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await drawn([
            device({ id: "a", name: "Lamp", kind: "switch", unit: "u1" }),
            device({ id: "b", name: "Lamp", kind: "switch", unit: "u1" })
        ]);
        fireEvent.contextMenu(screen.getByRole("listitem"));
        expect(await screen.findAllByRole("menuitem", { name: "Open Lamp" })).toHaveLength(2);
        expect(errors.mock.calls.filter(([said]) => String(said).includes("same key"))).toEqual([]);
        errors.mockRestore();
    });

    it("switches the device from what the card reads, too", async () => {
        await drawn([device({ model: "Plug S" })]);
        fireEvent.click(screen.getByTitle("Plug S"));
        expect(pressed.at(-1)).toEqual(["device-1", "turn-on"]);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("puts a favorite back when the server refuses it", async () => {
        await drawn([device({})]);
        fireEvent.contextMenu(screen.getByRole("listitem"));
        fireEvent.click(await screen.findByText("Add to favorites"));
        await screen.findByText("That could not be saved.");
        fireEvent.click(screen.getByRole("radio", { name: "Favorites" }));
        expect(screen.getByText("No favorites yet")).toBeTruthy();
    });

    it("switches the device wherever the card is pressed, and opens it from its icon", async () => {
        await drawn([device({})]);
        fireEvent.click(screen.getByRole("button", { name: "Desk lamp" }));
        expect(pressed.at(-1)).toEqual(["device-1", "turn-on"]);
        expect(screen.queryByRole("dialog")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: /^Open Desk lamp/ }));
        expect(await screen.findByRole("dialog")).toBeTruthy();
    });

    it("opens a card with nothing to switch from anywhere on it", async () => {
        await drawn([device({ kind: "sensor", name: "Hall sensor", controllable: false })]);
        fireEvent.click(screen.getByRole("button", { name: "Hall sensor" }));
        expect(await screen.findByRole("dialog")).toBeTruthy();
    });
});
