// @vitest-environment jsdom
/**
 * Linking by QR: an unlinked device shows its code and, beside it, a QR of the
 * Devices tab with that code in the address; a manager's phone that scans it
 * lands on the tab with the code already typed and the caret on the name, so
 * linking is a name and one tap.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ search: "" }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(state.search) }));
vi.mock("@polaris/app-host/client", () => ({
    hostUi: {
        qrCode: {
            QRCodeSVG: ({ value }: { value: string }) => <svg data-testid="qr" data-value={value} />
        },
        displayFormat: { useDisplayFormat: () => ({ dateTime: (x: string) => x }) }
    }
}));
const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key;
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({
    // One function for every render, as the real hook gives: the tab reloads when it changes.
    useHospitalityT: () => t,
    readCache: () => null,
    unwrap: async (call: () => Promise<{ ok: boolean }>) => {
        const answer = await call();
        if (!answer.ok) throw new Error("refused");
        return answer;
    }
}));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({ queuedCount: async () => 0 }));
vi.mock("@polaris-app/hospitality/src/screens/live-client", () => ({
    useHospitalityLive: () => undefined
}));
vi.mock("@polaris-app/hospitality/src/screens/lan-address", () => ({
    LanAddressPanel: () => null,
    useAddresses: () => ({}),
    useMoveToLan: () => undefined
}));
// The work screens of a linked device are not what is tested here.
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ DegradedBanner: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/print-agent", () => ({ PrintAgent: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/service-screen", () => ({
    ServiceScreen: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/kitchen-screen", () => ({
    KitchenScreen: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/till-screen", () => ({ TillScreen: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/calling-screen", () => ({
    CallingScreen: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/clock-screen", () => ({ ClockTerminal: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/delivery-screen", () => ({
    DeliveryScreen: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/expo-screen", () => ({ ExpoScreen: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/customer-display", () => ({
    CustomerDisplay: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/reservations-screen", () => ({
    ReservationsScreen: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/staff-gate", () => ({
    StaffGate: ({ children }: { children: unknown }) => children
}));
vi.mock("@polaris-app/hospitality/src/actions/catalog", () => ({
    readMenuAction: async () => ({ ok: true, menu: { venueId: "venue-a" } })
}));
const approve = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@polaris-app/hospitality/src/actions/devices", () => ({
    listDevicesAction: vi.fn(async () => ({ ok: true, devices: [] })),
    approveDeviceAction: approve,
    renameDeviceAction: vi.fn(async () => ({ ok: true })),
    revokeDeviceAction: vi.fn(async () => ({ ok: true })),
    setDeviceRoleAction: vi.fn(async () => ({ ok: true }))
}));

const { LinkScreen } = await import("@polaris-app/hospitality/src/screens/device-screens");
const { DevicesScreen } = await import("@polaris-app/hospitality/src/screens/devices-screen");
const { ToastProvider } = await import("@polaris/ui");
const { approveLink, codeFromLink } =
    await import("@polaris-app/hospitality/src/model/device-link");

beforeEach(() => {
    state.search = "";
    approve.mockClear();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("the approve link", () => {
    it("points at the Devices tab with the code in the address", () => {
        expect(approveLink("http://192.168.1.20:3000", "ABCDEFGH")).toBe(
            "http://192.168.1.20:3000/hospitality/devices?code=ABCDEFGH"
        );
    });

    it("reads back only a code that can be one", () => {
        expect(codeFromLink("abcdefgh")).toBe("ABCD-EFGH");
        expect(codeFromLink("ABCD-EFGH")).toBe("ABCD-EFGH");
        expect(codeFromLink("ABCD")).toBe("");
        expect(codeFromLink("ABCDEFG0")).toBe("");
        expect(codeFromLink(null)).toBe("");
    });
});

describe("an unlinked device", () => {
    it("shows its code and a QR that opens the Devices tab with it", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? "{}")) as { step?: string };
                if (body.step === "start")
                    return new Response(
                        JSON.stringify({
                            deviceCode: "device-secret",
                            userCode: "ABCDEFGH",
                            interval: 60_000
                        })
                    );
                return new Response(JSON.stringify({ status: "pending" }));
            })
        );
        render(<LinkScreen />);
        expect((await screen.findByRole("status", { name: "link.code" })).textContent).toBe(
            "ABCD-EFGH"
        );
        const qr = screen.getByTestId("qr");
        expect(qr.getAttribute("data-value")).toBe(
            `${window.location.origin}/hospitality/devices?code=ABCDEFGH`
        );
        // The device's own secret never goes into the picture anyone can photograph.
        expect(qr.getAttribute("data-value")).not.toContain("device-secret");
        expect(screen.getByRole("img", { name: "link.qr" })).toBeTruthy();
    });

    it("copies its code with Polaris' icon-only copy button (BUG-0191)", async () => {
        const writeText = vi.fn(async () => undefined);
        vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
        vi.stubGlobal(
            "fetch",
            vi.fn(async (_url: string, init?: RequestInit) => {
                const body = JSON.parse(String(init?.body ?? "{}")) as { step?: string };
                if (body.step === "start")
                    return new Response(
                        JSON.stringify({
                            deviceCode: "device-secret",
                            userCode: "ABCDEFGH",
                            interval: 60_000
                        })
                    );
                return new Response(JSON.stringify({ status: "pending" }));
            })
        );
        render(<LinkScreen />);
        await screen.findByRole("status", { name: "link.code" });
        const copy = screen.getByRole("button", { name: /link\.code/ });
        // An icon, never the word: the button has no text of its own.
        expect(copy.textContent).toBe("");
        fireEvent.click(copy);
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("ABCD-EFGH"));
        // A standard card, not a page-sized slab: the code is never drawn larger than text-xl.
        expect(screen.getByRole("status", { name: "link.code" }).className).toContain("text-xl");
    });
});

describe("the Devices tab opened from that QR", () => {
    it("has the code typed and the caret on the name, and links with one tap", async () => {
        state.search = "code=ABCDEFGH";
        render(
            <ToastProvider>
                <DevicesScreen />
            </ToastProvider>
        );
        const code = screen.getByRole("textbox", { name: "devices.code" }) as HTMLInputElement;
        expect(code.value).toBe("ABCDEFGH");
        const name = screen.getByPlaceholderText("devices.namePlaceholder");
        await waitFor(() => expect(document.activeElement).toBe(name));
        fireEvent.change(name, { target: { value: "Barra 1" } });
        const link = screen.getByRole("button", { name: "devices.link" });
        await waitFor(() => expect((link as HTMLButtonElement).disabled).toBe(false));
        await act(async () => fireEvent.click(link));
        expect(approve).toHaveBeenCalledWith({
            userCode: "ABCD-EFGH",
            venueId: "venue-a",
            name: "Barra 1",
            role: "handheld"
        });
    });

    it("leaves the field empty for a code that cannot be one", () => {
        state.search = "code=<script>";
        render(
            <ToastProvider>
                <DevicesScreen />
            </ToastProvider>
        );
        expect(
            (screen.getByRole("textbox", { name: "devices.code" }) as HTMLInputElement).value
        ).toBe("");
    });
});
