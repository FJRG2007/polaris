// @vitest-environment jsdom

/**
 * Tapo under "Connect devices": its cameras are found there by name, with
 * Tapo's own mark, and picking it opens the cameras screen's add form on the
 * Tapo profile rather than a form of its own. Also the page a connection's
 * steps send somebody to, offered as a button when no step names it (LG's
 * token page).
 */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    startDevicePairingAction: async () => ({}),
    pollDevicePairingAction: async () => ({}),
    connectDeviceAccountAction: async () => ({}),
    reconnectDeviceAccountAction: async () => ({})
}));

const { ConnectDialog } = await import("@polaris-app/places/src/screens/devices/connect-dialog");

afterEach(cleanup);

function drawn(onClose = () => {}) {
    render(
        withMessages(
            <ConnectDialog open reconnect={null} onClose={onClose} onConnected={() => {}} />
        )
    );
    return screen.getByRole("searchbox");
}

function pick(search: HTMLElement, query: string) {
    fireEvent.change(search, { target: { value: query } });
    fireEvent.keyDown(search, { key: "Enter" });
}

describe("Tapo in Connect devices", () => {
    it("is listed by name with its own logo and says it brings cameras", () => {
        const search = drawn();
        fireEvent.change(search, { target: { value: "tapo camera" } });
        const list = screen.getByRole("list");
        const tile = within(list).getByTitle("Tapo").closest("button")!;
        expect(tile.querySelector('img[src="/logos/tapo.svg"]')).toBeTruthy();
        expect(within(tile).getByText(/cameras/)).toBeTruthy();
    });

    it("opens the cameras screen's add form on the Tapo profile", () => {
        const onClose = vi.fn();
        pick(drawn(onClose), "tapo camera");
        expect(screen.queryByRole("searchbox")).toBeNull();
        // Nothing to type here: the cameras form asks for it.
        expect(screen.queryByRole("textbox")).toBeNull();
        expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
        const add = screen.getByRole("link", { name: "Add camera" });
        expect(add.getAttribute("href")).toBe("/places/cameras?add=tapo-cloud");
        fireEvent.click(add);
        expect(onClose).toHaveBeenCalled();
    });
});

describe("the page a connection's steps send you to", () => {
    it("is a button under the steps when no step names it", () => {
        pick(drawn(), "lg thinq");
        const link = screen.getByRole("link", { name: /Get a token from LG/ });
        expect(link.getAttribute("href")).toBe("https://connect-pat.lgthinq.com");
        expect(link.getAttribute("target")).toBe("_blank");
        expect(screen.getByText(/Permission to view all devices/)).toBeTruthy();
    });
});
