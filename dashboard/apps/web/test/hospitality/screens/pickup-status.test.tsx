// @vitest-environment jsdom
/**
 * The takeaway number on the guest's receipt page: it asks again on its own
 * and, when the order turns ready, says so on the page and in the tab's
 * title; a browser that cannot take a push alert is told to keep the page
 * open instead of being offered a button that cannot work; one that can is
 * offered the alert; a collected order offers nothing.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { PickupStatus, POLL_MS } = await import("@polaris-app/hospitality/src/screens/pickup-status");

const TOKEN = "b".repeat(32);
const words = {
    number: "number", preparing: "preparing", preparingHint: "preparingHint", ready: "ready", readyHint: "readyHint", collected: "collected",
    notify: "notify", notifyOn: "notifyOn", notifyOff: "notifyOff", keepOpen: "keepOpen", blocked: "blocked", failed: "failed", readyTitle: "#12 ready"
};

beforeEach(() => {
    document.title = "Receipt";
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("guest pickup status", () => {
    it("turns ready on its own, and says so in the tab", async () => {
        vi.useFakeTimers();
        const fetch = vi.fn(async () => Response.json({ no: 12, state: "ready", readyAt: new Date().toISOString() }));
        vi.stubGlobal("fetch", fetch);
        render(<PickupStatus token={TOKEN} initial={{ no: 12, state: "preparing", readyAt: null }} vapidKey={null} words={words} />);
        expect(screen.getByText("preparing")).toBeTruthy();
        // No push here: keep the page open, it rings.
        expect(screen.getByText("keepOpen")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /notify/ })).toBeNull();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(POLL_MS + 10);
        });
        expect(fetch).toHaveBeenCalledWith(`/api/hospitality/pickup?t=${TOKEN}`, { cache: "no-store" });
        expect(screen.getByText("ready")).toBeTruthy();
        expect(document.querySelector("[data-pickup-state]")!.getAttribute("data-pickup-state")).toBe("ready");
        expect(document.title).toBe("#12 ready");
    });

    it("offers the alert where the browser can take it", () => {
        vi.stubGlobal("PushManager", function PushManager() {});
        vi.stubGlobal("Notification", Object.assign(function Notification() {}, { permission: "default" }));
        Object.defineProperty(navigator, "serviceWorker", { value: {}, configurable: true });
        render(<PickupStatus token={TOKEN} initial={{ no: 12, state: "preparing", readyAt: null }} vapidKey="BKey" words={words} />);
        expect(screen.getByRole("button", { name: /notify/ })).toBeTruthy();
        delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    });

    it("offers nothing once collected", () => {
        render(<PickupStatus token={TOKEN} initial={{ no: 12, state: "collected", readyAt: null }} vapidKey="BKey" words={words} />);
        expect(screen.getByText("collected")).toBeTruthy();
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.queryByText("keepOpen")).toBeNull();
    });
});
