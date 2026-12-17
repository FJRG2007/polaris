// @vitest-environment jsdom

/**
 * A device whose name is not its maker's: the maker's is offered in its dialog,
 * never applied without asking, and taking it saves that name.
 */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const calls: { action: string; args: unknown[] }[] = [];

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    listRoomsAction: async () => ({ rooms: [] }),
    saveRoomAction: async () => ({}),
    saveDeviceAction: async (...args: unknown[]) => {
        calls.push({ action: "device", args });
        return { device: lock };
    }
}));

const { DeviceDialog } = await import("@polaris-app/places/src/screens/devices/device-dialog");

const lock: DeviceView = {
    id: "lock",
    vendor: "nuki",
    kind: "lock",
    name: "Fixture lock",
    sourceName: "Living Room",
    zone: "",
    placeId: null,
    model: "",
    firmware: "",
    state: "locked",
    doorState: "none",
    batteryPercent: 64,
    batteryCritical: false,
    online: true,
    controllable: true,
    reading: null,
    stateAt: null
};

async function painted(): Promise<void> {
    await act(async () => {
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    });
}

beforeEach(() => {
    calls.length = 0;
});
afterEach(cleanup);

function open(device: DeviceView) {
    render(
        withMessages(
            <DeviceDialog device={device} places={[]} onClose={() => {}} onSaved={() => {}} />
        )
    );
}

describe("the maker's name of a device", () => {
    it("is offered, and saved once taken", async () => {
        open(lock);
        await painted();
        expect(screen.getByText('Its maker\'s app calls it "Living Room".')).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Use that name" }));
        expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Living Room");
        expect(screen.queryByText(/calls it/)).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await painted();
        expect(JSON.stringify(calls[0]?.args)).toContain('"name":"Living Room"');
    });

    it("is not offered when it is the name already", async () => {
        open({ ...lock, sourceName: null });
        await painted();
        expect(screen.queryByRole("button", { name: "Use that name" })).toBeNull();
    });
});
