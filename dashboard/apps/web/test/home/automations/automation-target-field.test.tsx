// @vitest-environment jsdom

/**
 * The "Which devices" field of a block: what it offers, and the count under it
 * once an area is picked - the same reading the engine makes on a run.
 */

import "@/components/app-host/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import {
    PlaceTargetField,
    RoomsProvider,
    TargetPlaceProvider
} from "@polaris-app/places/src/screens/automations/flow-fields";
import { DevicesProvider } from "@polaris-app/places/src/screens/automations/device-select";

const { ROOMS, LABELS, DEVICES } = vi.hoisted(() => {
    const rooms = [{ id: "kitchen", placeId: "p", name: "Kitchen", floor: "Ground", floorId: "g" }];
    const labels = [{ id: "top", placeId: "p", name: "Ceiling" }];
    const devices = [
        { id: "a", name: "Ceiling lamp", kind: "light", roomId: "kitchen", labelIds: ["top"] },
        { id: "b", name: "Counter lamp", kind: "light", roomId: "kitchen", labelIds: [] },
        { id: "c", name: "Kettle", kind: "outlet", roomId: "kitchen" }
    ].map((device) => ({ ...device, controllable: true, zone: "" })) as unknown as DeviceView[];
    return { ROOMS: rooms, LABELS: labels, DEVICES: devices };
});

vi.mock("@polaris-app/places/src/screens/automations/actions", async () => ({
    ...(await import("./fake-device-actions")).fakeDeviceActions(DEVICES, ROOMS)
}));

const KNOWN = {
    placeId: "p",
    byId: new Map(),
    gone: new Set<string>(),
    has: { watchable: true, sensor: true, operable: true, mirrorable: true },
    remember: () => undefined
};

function draw(block: Record<string, unknown>) {
    render(
        <RoomsProvider value={ROOMS}>
            <TargetPlaceProvider value={{ labels: LABELS }}>
                <DevicesProvider value={KNOWN}>
                <PlaceTargetField
                    block={{ id: "s", kind: "device", deviceId: "", do: "turn-on", ...block }}
                    path={[]}
                    onChange={() => undefined}
                />
                </DevicesProvider>
            </TargetPlaceProvider>
        </RoomsProvider>
    );
}

afterEach(cleanup);

describe("which devices a block is about", () => {
    it("draws no count while the devices are the ones chosen", () => {
        draw({});
        expect(document.querySelector("[aria-live]")).toBeNull();
        expect(screen.queryByText("Except")).toBeNull();
    });

    it("counts the lights of a room, less what is left out", async () => {
        draw({
            targets: [{ kind: "room", id: "kitchen" }],
            only: ["light"],
            exclude: [{ kind: "label", id: "top" }]
        });
        expect(await screen.findByText("1 light, 1 excluded")).toBeTruthy();
        expect(await screen.findByText("Light")).toBeTruthy();
        expect(await screen.findByText("All labeled Ceiling")).toBeTruthy();
    });

    it("counts every kind in the whole place", async () => {
        draw({ targets: [{ kind: "place", id: "all" }] });
        expect(await screen.findByText("3 devices")).toBeTruthy();
    });

    it("says so when nothing there answers", async () => {
        draw({ targets: [{ kind: "label", id: "top" }], only: ["lock"] });
        expect(await screen.findByText("Nothing there answers this yet.")).toBeTruthy();
    });
});
