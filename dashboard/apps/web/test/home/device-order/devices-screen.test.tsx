// @vitest-environment jsdom

/** Ctrl-click and long press collect presses; the icon reorders the cards. */

import "@/components/app-host/client";
import { withMessages } from "../../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

function device(id: string, name: string): DeviceView {
    return {
        id,
        vendor: "tuya",
        kind: "outlet",
        name,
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
        stateAt: null
    };
}

const single: string[] = [];
const batches: { deviceId: string; action: string }[][] = [];
const saved: string[][] = [];

import { pagedDevices } from "../support/paged-devices";

vi.mock("next/navigation", async (original) => ({
    ...(await original<typeof import("next/navigation")>()),
    useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined })
}));

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    listRoomsAction: async () => ({ rooms: [] }),
    listFavoritesAction: async () => ({ keys: [] }),
    listPlaceHardwareAction: async () => ({ hardware: [] }),
    devicePageAction: async (ask: unknown) =>
        pagedDevices(
            ask,
            [device("a", "Alpha"), device("b", "Bravo")],
            [
            {
                id: "account-1",
                brand: "Tuya",
                connection: "tuya-app",
                connectionLabel: "Tuya",
                label: "Home",
                status: "ok",
                statusNote: "",
                lastSyncedAt: null,
                settings: {},
                deviceCount: 2
            }
        ]
        ),
    listLightGroupsAction: async () => ({ groups: [] }),
    syncDevicesAction: async () => ({}),
    deviceHistoryAction: async () => ({ events: [] }),
    listDeviceOrderAction: async () => ({ keys: [] }),
    saveDeviceOrderAction: async ({ keys }: { keys: string[] }) => {
        saved.push(keys);
        return {};
    },
    operateDeviceAction: async (id: string) => {
        single.push(id);
        return {};
    },
    operateDevicesAction: async ({ presses }: { presses: (typeof batches)[number] }) => {
        batches.push(presses);
        return {
            answers: presses.map((one) =>
                one.deviceId === "b" ? { error: "Bravo is not answering" } : {}
            )
        };
    }
}));

const { DevicesView } = await import("@polaris-app/places/src/screens/devices/devices-view");

let renders = 0;

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    single.length = 0;
    batches.length = 0;
    saved.length = 0;
});

async function drawn() {
    render(
        withMessages(
            <DevicesView
                places={[]}
                placeId="place-1"
                cacheKey={`order-${(renders += 1)}`}
                canControl
                canManage={false}
            />
        )
    );
    await screen.findAllByRole("listitem");
}

const power = (name: string) => screen.getByRole("switch", { name: `Turn ${name} on or off` });
const names = () =>
    screen
        .getAllByRole("listitem")
        .map((item) => (item.textContent!.includes("Alpha") ? "a" : "b"));

describe("picking several", () => {
    it("collects Ctrl-clicks, runs them in one call and says how each went", async () => {
        await drawn();
        fireEvent.click(power("Alpha"), { ctrlKey: true });
        fireEvent.click(power("Bravo"), { metaKey: true });
        expect(single).toEqual([]);
        expect(screen.getByText("2 actions selected")).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Run all" }));
        });
        await screen.findByText("1 failed");
        expect(batches).toHaveLength(1);
        expect(batches[0]!.map((one) => [one.deviceId, one.action])).toEqual([
            ["a", "turn-on"],
            ["b", "turn-on"]
        ]);
        expect(screen.getAllByText(/Bravo is not answering/).length).toBeGreaterThan(0);
        expect(power("Alpha").getAttribute("aria-checked")).toBe("true");
        expect(power("Bravo").getAttribute("aria-checked")).toBe("false");
    });

    it("runs a plain click at once, and Escape drops a selection", async () => {
        await drawn();
        fireEvent.click(power("Alpha"), { ctrlKey: true });
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("button", { name: "Run all" })).toBeNull();
        fireEvent.click(power("Bravo"));
        expect(single).toEqual(["b"]);
    });

    it("starts on a long press, after which taps add", async () => {
        await drawn();
        vi.useFakeTimers();
        fireEvent.pointerDown(power("Alpha"), { pointerType: "touch" });
        act(() => void vi.advanceTimersByTime(600));
        fireEvent.pointerUp(power("Alpha"), { pointerType: "touch" });
        fireEvent.pointerDown(power("Bravo"), { pointerType: "touch" });
        fireEvent.pointerUp(power("Bravo"), { pointerType: "touch" });
        fireEvent.click(power("Bravo"));
        expect(screen.getByText("2 actions selected")).toBeTruthy();
        expect(single).toEqual([]);
    });
});

describe("the icon as a handle", () => {
    it("moves a card with the arrow keys and keeps the order", async () => {
        await drawn();
        expect(names()).toEqual(["a", "b"]);
        fireEvent.keyDown(screen.getByRole("button", { name: /^Open Alpha: drag/ }), {
            key: "ArrowRight"
        });
        await waitFor(() => expect(saved).toEqual([["device:b", "device:a"]]));
        expect(names()).toEqual(["b", "a"]);
    });

    it("drops a card onto another", async () => {
        await drawn();
        const target = screen.getAllByRole("listitem")[1]!;
        document.elementFromPoint = () => target;
        const handle = screen.getByRole("button", { name: /^Open Alpha: drag/ });
        const at = { pointerId: 1, button: 0, pointerType: "mouse" };
        fireEvent.pointerDown(handle, { ...at, clientX: 0, clientY: 200 });
        fireEvent.pointerMove(handle, { ...at, clientX: 50, clientY: 200 });
        fireEvent.pointerUp(handle, { ...at, clientX: 50, clientY: 200 });
        await waitFor(() => expect(saved).toEqual([["device:b", "device:a"]]));
    });
});
