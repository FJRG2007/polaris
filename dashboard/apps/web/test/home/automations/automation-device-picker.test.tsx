// @vitest-environment jsdom

/** The device picker of an automation block: the server searches and pages it. */

import "@/components/app-host/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
    DeviceSelect,
    DevicesProvider
} from "@polaris-app/places/src/screens/automations/device-select";

const { asked, lamp } = vi.hoisted(() => ({
    asked: [] as { query: string; cursor: string | null; exclude?: string[] }[],
    lamp: (id: string, name: string) => ({
        id,
        name,
        kind: "light",
        zone: "",
        controllable: true
    })
}));

vi.mock("@polaris-app/places/src/screens/automations/actions", () => ({
    searchAutomationDevicesAction: async (ask: (typeof asked)[number]) => {
        asked.push(ask);
        if (ask.query) return { items: [lamp("found", "Porch lamp")], next: null };
        return ask.cursor
            ? { items: [lamp("far", "Attic lamp")], next: null }
            : { items: [lamp("near", "Bedroom lamp")], next: "near" };
    }
}));

const held = lamp("held", "Desk lamp") as unknown as DeviceView;

function draw(value: string, gone: string[] = [], onPick = vi.fn()) {
    render(
        <DevicesProvider
            value={{
                placeId: "place-1",
                byId: new Map([[held.id, held]]),
                gone: new Set(gone),
                has: { watchable: true, sensor: true, operable: true, mirrorable: true },
                remember: () => undefined
            }}
        >
            <DeviceSelect
                filter="operable"
                value={value}
                onPick={onPick}
                missingLabel="Removed device"
                aria-label="Device"
            />
        </DevicesProvider>
    );
    return onPick;
}

const open = () =>
    fireEvent.keyDown(screen.getByRole("button", { name: "Device" }), { key: "ArrowDown" });

beforeEach(() => {
    // The list is virtualized, and jsdom measures nothing.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 300,
        bottom: 288,
        width: 300,
        height: 288,
        toJSON: () => ({})
    });
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, value: 288 });
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, value: 300 });
});

afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
    asked.length = 0;
});

describe("an automation's device picker", () => {
    it("names the chosen device without asking, and one that is gone as gone", () => {
        draw("held");
        expect(screen.getByRole("button", { name: "Device" }).textContent).toBe("Desk lamp");
        cleanup();
        draw("lost", ["lost"]);
        expect(screen.getByRole("button", { name: "Device" }).textContent).toBe("Removed device");
        expect(asked).toHaveLength(0);
    });

    it("lists what the screen holds, then reads page after page", async () => {
        draw("");
        open();
        expect(screen.getByText("Desk lamp")).toBeTruthy();
        expect(await screen.findByText("Bedroom lamp")).toBeTruthy();
        expect(await screen.findByText("Attic lamp")).toBeTruthy();
        expect(asked[0]!.exclude).toEqual(["held"]);
        expect(asked.map((one) => one.cursor)).toEqual([null, "near"]);
    });

    it("searches on the server and picks a result", async () => {
        const onPick = draw("");
        open();
        fireEvent.change(screen.getByRole("textbox"), { target: { value: "porch" } });
        fireEvent.click(await screen.findByText("Porch lamp"));
        expect(asked.at(-1)!.query).toBe("porch");
        expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: "found" }));
    });
});
