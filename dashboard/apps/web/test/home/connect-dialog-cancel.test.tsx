// @vitest-environment jsdom

/**
 * Finding a Matter device on the network can take a couple of minutes, and the
 * dialog used to hold Cancel off the whole time. Cancel now closes it at once,
 * and an answer that arrives afterwards is dropped rather than shown.
 */

import { act } from "react";
import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

let answer: (value: { error?: string }) => void = () => undefined;

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    startDevicePairingAction: async () => ({ state: {} }),
    pollDevicePairingAction: async () => ({}),
    connectDeviceAccountAction: () =>
        new Promise((resolve) => {
            answer = resolve;
        }),
    discoverDeviceUnitsAction: async () => ({ units: [] }),
    reconnectDeviceAccountAction: async () => ({})
}));

const { ConnectDialog } = await import("@polaris-app/places/src/screens/devices/connect-dialog");

afterEach(() => cleanup());

describe("cancelling a connection that is still being checked", () => {
    it("closes at once, and drops the answer that comes after", async () => {
        const onClose = vi.fn();
        const onConnected = vi.fn();
        render(
            withMessages(
                <ConnectDialog
                    open
                    start="matter"
                    reconnect={null}
                    onClose={onClose}
                    onConnected={onConnected}
                />
            )
        );
        await act(async () => undefined);
        fireEvent.change(screen.getByRole("textbox", { name: /pairing code/i }), {
            target: { value: "34970112332" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Connect" }));
        await act(async () => undefined);
        expect(screen.getByRole("button", { name: /checking/i })).toBeTruthy();

        const cancel = screen.getByRole("button", { name: "Cancel" });
        expect((cancel as HTMLButtonElement).disabled).toBe(false);
        fireEvent.click(cancel);
        expect(onClose).toHaveBeenCalledTimes(1);

        await act(async () => {
            answer({ error: "The device did not answer" });
        });
        expect(screen.queryByText("The device did not answer")).toBeNull();
        expect(onConnected).not.toHaveBeenCalled();
    });
});
