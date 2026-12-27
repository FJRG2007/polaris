// @vitest-environment jsdom

/** "By target" in the add dialog: laid out from where the devices are, each
 *  group's devices read from the server as it is opened or searched. */

import "@/components/app-host/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DevicesProvider } from "@polaris-app/places/src/screens/automations/device-select";
import {
    AddBlockButton,
    RoomsProvider
} from "@polaris-app/places/src/screens/automations/add-block";

const { asked } = vi.hoisted(() => ({
    asked: [] as { query: string; cursor: string | null; roomId?: string }[]
}));

vi.mock("@polaris-app/places/src/screens/automations/actions", () => ({
    automationTargetsAction: async () => ({
        groups: [{ roomId: "kitchen", kind: "light" }],
        samples: []
    }),
    searchAutomationDevicesAction: async (ask: (typeof asked)[number]) => {
        asked.push(ask);
        const name = ask.query ? "Porch lamp" : "Ceiling lamp";
        return {
            items: [{ id: name, name, kind: "light", zone: "", controllable: true }],
            next: null
        };
    }
}));

const ROOMS = [{ id: "kitchen", placeId: "p", name: "Kitchen", floor: "", floorId: "" }];

afterEach(cleanup);

describe("adding a condition by target", () => {
    it("reads a room's devices when shown, searches them, and picks one", async () => {
        const onPick = vi.fn();
        render(
            <RoomsProvider value={ROOMS}>
                <DevicesProvider
                    value={{
                        placeId: "p",
                        byId: new Map(),
                        gone: new Set(),
                        has: { watchable: true, sensor: true, operable: true, mirrorable: true },
                        remember: () => undefined
                    }}
                >
                    <AddBlockButton role="condition" label="Add" byTarget onPick={onPick} />
                </DevicesProvider>
            </RoomsProvider>
        );
        await vi.waitFor(() => expect(screen.getByRole("button", { name: "Add" })).toBeTruthy());
        await new Promise((done) => setTimeout(done, 0));
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        expect(await screen.findByText("Ceiling lamp")).toBeTruthy();
        expect(asked[0]!.roomId).toBe("kitchen");

        fireEvent.change(screen.getByRole("searchbox"), { target: { value: "porch" } });
        fireEvent.click(await screen.findByText("Porch lamp"));
        expect(asked.at(-1)!.query).toBe("porch");
        fireEvent.click(await screen.findByText("A device's state"));
        expect(onPick).toHaveBeenCalledWith(
            expect.any(String),
            expect.objectContaining({ id: "Porch lamp" })
        );
    });
});
