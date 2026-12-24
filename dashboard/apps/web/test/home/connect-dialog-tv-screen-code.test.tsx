// @vitest-environment jsdom

/**
 * Pairing a Google TV / Android TV: the code is shown on the TV's own screen,
 * never emailed, so the dialog has to say that and draw it as one box a
 * character - not the plain field an emailed code gets - and send it the
 * moment the last character lands, with no Connect press needed.
 */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const started: unknown[] = [];
const polled: { state: Record<string, string> }[] = [];
let pollAnswer: { error?: string; devices?: unknown[]; accounts?: unknown[] } = {};

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    startDevicePairingAction: async (input: unknown) => {
        started.push(input);
        return { state: { vToken: "vt-1" } };
    },
    pollDevicePairingAction: async (input: { state: Record<string, string> }) => {
        polled.push(input);
        return pollAnswer;
    },
    connectDeviceAccountAction: async () => ({}),
    discoverDeviceUnitsAction: async () => ({ units: [] }),
    reconnectDeviceAccountAction: async () => ({})
}));

const { ConnectDialog } = await import("@polaris-app/places/src/screens/devices/connect-dialog");

afterEach(() => {
    cleanup();
    started.length = 0;
    polled.length = 0;
    pollAnswer = {};
});

/** Through the make and the host field, to the "Show the code on the TV" step. */
async function toCodeStep(onConnected = vi.fn()) {
    render(
        withMessages(
            <ConnectDialog open reconnect={null} onClose={() => {}} onConnected={onConnected} />
        )
    );
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "google tv" } });
    fireEvent.click(screen.getByRole("button", { name: /^Google TV/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "TV address" }), {
        target: { value: "192.168.1.50" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Show the code on the TV" }));
    const box = await screen.findByRole("textbox", { name: "Code on the TV screen" });
    return { onConnected, box };
}

describe("an Android TV / Google TV pairing code", () => {
    it("is drawn one box a character, never the emailed-code field or label", async () => {
        const { box } = await toCodeStep();
        expect(started).toHaveLength(1);
        // The emailed-code wording never appears for this connection.
        expect(screen.queryByText(/emailed/i)).toBeNull();
        expect(screen.queryByRole("textbox", { name: "Code from the email" })).toBeNull();
        // One real input, drawn as six boxes - the 2FA-style code input.
        expect(box.tagName).toBe("INPUT");
        expect(document.querySelectorAll("[data-slot]")).toHaveLength(6);
    });

    it("sends the code the moment the sixth character lands, with no Connect press", async () => {
        const { onConnected, box } = await toCodeStep();
        pollAnswer = { devices: [{ id: "tv-1" }], accounts: [] };
        fireEvent.paste(box, { clipboardData: { getData: () => "a1b2c3" } });
        await waitFor(() => expect(polled).toHaveLength(1));
        expect(polled[0]!.state).toMatchObject({ code: "A1B2C3" });
        await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
        expect(onConnected).toHaveBeenCalledWith({ devices: [{ id: "tv-1" }], accounts: [] });
    });

    it("leaves the boxes in place on a wrong code, so it can be corrected", async () => {
        const { box } = await toCodeStep();
        pollAnswer = { error: "That code is not right or has expired. Ask for a new one." };
        fireEvent.paste(box, { clipboardData: { getData: () => "ffffff" } });
        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(screen.getByRole("textbox", { name: "Code on the TV screen" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Show a new code" })).toBeTruthy();
    });
});
