// @vitest-environment jsdom
/**
 * BUG-0221: the Devices tab lists the addresses a device is opened on, and each
 * one a new device can use carries a QR of its link page, so the person setting
 * up a handheld scans it instead of typing a long address. A LAN address only
 * the venue certificate vouches for keeps the certificate hint, in the row and
 * beside its QR; one that answers as another server gets no QR at all.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({
    hostUi: { qrCode: { QRCodeSVG: ({ value }: { value: string }) => <svg data-testid="qr" data-value={value} /> } }
}));
const t = (key: string) => key;
vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => t }));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({ queuedCount: async () => 0 }));
vi.mock("@polaris/core/instance-fallback", () => ({
    readInstance: () => ({ id: "instance-a" }),
    verifyAlternate: async (origin: string) =>
        origin === "https://192.168.1.20" ? { kind: "unreachable", certificate: true } : origin === "https://10.0.0.9" ? { kind: "different" } : { kind: "same" }
}));

const { LanAddressPanel } = await import("@polaris-app/hospitality/src/screens/lan-address");

beforeEach(() => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ addresses: ["https://polaris.example.com", "https://192.168.1.20", "https://10.0.0.9"] })))
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("the Devices tab's addresses", () => {
    it("offers the internet address's link page as a QR, with no certificate step", async () => {
        render(<LanAddressPanel />);
        fireEvent.click(await screen.findByRole("button", { name: "lan.qr: lan.internet" }));
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByTestId("qr").getAttribute("data-value")).toBe("https://polaris.example.com/hospitality-link");
        expect(within(dialog).getByRole("button", { name: /lan\.internet/ })).toBeTruthy();
        expect(within(dialog).queryByText("lan.certHint")).toBeNull();
    });

    it("keeps the certificate hint on a venue-certificate address, in the row and beside its QR", async () => {
        render(<LanAddressPanel />);
        // The row says the certificate is what is missing, not that the address is down.
        expect(await screen.findByText("lan.reach.certificate")).toBeTruthy();
        expect(await screen.findByText("lan.reach.other")).toBeTruthy();
        const local = await screen.findAllByRole("button", { name: "lan.qr: lan.local" });
        // The address another server answers on is never offered to a new device.
        expect(local).toHaveLength(1);
        fireEvent.click(local[0]!);
        const dialog = await screen.findByRole("dialog");
        expect(within(dialog).getByTestId("qr").getAttribute("data-value")).toBe("https://192.168.1.20/hospitality-link");
        expect(within(dialog).getByText("lan.certHint")).toBeTruthy();
        expect(within(dialog).getByRole("link", { name: /lan\.cert/ }).getAttribute("href")).toBe("/api/system/local-ca");
    });
});
