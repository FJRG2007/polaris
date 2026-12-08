// @vitest-environment jsdom
/**
 * The Devices tab, rendered: the internet address with the Polaris domain is
 * shown even when the server has no LAN address (BUG-0105), the list is the
 * shared Polaris table with its empty row, and a device that links elsewhere
 * appears from the live channel without a reload (BUG-0106). Light and dark
 * only differ by the design tokens, so both themes draw the same rows.
 */

import { createDisplayFormat, DISPLAY_DEFAULTS } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";

const state = vi.hoisted(() => ({ devices: [] as object[], sources: [] as { onmessage: ((e: MessageEvent) => void) | null; url: string }[] }));

vi.mock("@polaris/app-host/client", () => ({ hostUi: { displayFormat: { useDisplayFormat: () => createDisplayFormat(DISPLAY_DEFAULTS) } } }));
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    useHospitalityT: () => (key: string, values?: Record<string, unknown>) => (values ? `${key}:${Object.values(values).join(",")}` : key),
    readCache: () => null,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({ queuedCount: async () => 0 }));
vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({ readMenuAction: async () => ({ ok: true, menu: { venueId: "venue-a", venues: [] } }) }));
vi.mock("@polaris-app/hospitality/src/actions/devices", () => ({
    listDevicesAction: vi.fn(async () => ({ ok: true, devices: state.devices })),
    approveDeviceAction: vi.fn(async () => ({ ok: true })),
    renameDeviceAction: vi.fn(async () => ({ ok: true })),
    revokeDeviceAction: vi.fn(async () => ({ ok: true })),
    setDeviceRoleAction: vi.fn(async () => ({ ok: true }))
}));

class FakeSource {
    onmessage: ((e: MessageEvent) => void) | null = null;
    constructor(readonly url: string) {
        state.sources.push(this);
    }
    close() {}
}

const { DevicesScreen } = await import("@polaris-app/hospitality/src/screens/devices-screen");
const { ToastProvider } = await import("@polaris/ui");

beforeEach(() => {
    state.devices = [];
    state.sources = [];
    vi.stubGlobal("EventSource", FakeSource);
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
            // An instance with only its public domain: no LAN address at all.
            if (url === "/api/instance") return new Response(JSON.stringify({ addresses: ["https://polaris.example.com"] }), { status: 200 });
            return new Response("{}", { status: 404 });
        })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe.each(["light", "dark"])("hospitality devices tab (%s)", (theme) => {
    it("shows the internet address with no LAN address, and an empty table row", async () => {
        document.documentElement.classList.toggle("dark", theme === "dark");
        render(
            <ToastProvider>
                <DevicesScreen />
            </ToastProvider>
        );
        expect(await screen.findByText("https://polaris.example.com/hospitality-link")).toBeTruthy();
        const table = await screen.findByRole("table");
        expect(await within(table).findByText("devices.none")).toBeTruthy();
        expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
            "devices.columns.device",
            "devices.columns.role",
            "devices.columns.lastSeen",
            "devices.columns.linked",
            "devices.columns.actions"
        ]);
    });

    it("adds a device that linked elsewhere from the live channel, without a reload", async () => {
        render(
            <ToastProvider>
                <DevicesScreen />
            </ToastProvider>
        );
        const table = await screen.findByRole("table");
        await within(table).findByText("devices.none");
        await waitFor(() => expect(state.sources.some((s) => s.url.includes("venue=venue-a"))).toBe(true));
        state.devices = [{ id: "d1", name: "Terrace PDA", role: "handheld", lastSeenAt: null, createdAt: new Date().toISOString() }];
        // A frame about the menu is not this screen's; one about devices is.
        const source = state.sources.find((s) => s.url.includes("venue=venue-a"))!;
        await act(async () => source.onmessage?.({ data: JSON.stringify({ topics: ["devices"] }) } as MessageEvent));
        expect(await within(table).findByText("Terrace PDA")).toBeTruthy();
        expect(within(table).queryByText("devices.none")).toBeNull();
    });
});
