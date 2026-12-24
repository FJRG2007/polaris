// @vitest-environment jsdom

/**
 * The Smart Life QR sign-in, as the dialog walks it: the code shown and waited
 * on, the moment the app confirms said on screen while the devices are moved
 * over, and no more polls once the sign-in is stored - each extra answered
 * poll used to add another connection.
 *
 * Drawn with the server actions replaced and the clock faked.
 */

import { act } from "react";
import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const polled: Record<string, unknown>[] = [];
let pollAnswer: { waiting?: boolean; confirmed?: boolean; error?: string } = { waiting: true };
let finish: (value: { devices: unknown[]; accounts: unknown[] }) => void = () => undefined;
const finished = vi.fn();

vi.mock("@polaris-app/places/src/screens/actions", () => ({
    startDevicePairingAction: async () => ({
        state: { token: "qr-token" },
        qr: "tuyaSmart--qr-token"
    }),
    pollDevicePairingAction: async (input: Record<string, unknown>) => {
        polled.push(input);
        return pollAnswer;
    },
    finishDevicePairingAction: () => {
        finished();
        return new Promise((resolve) => {
            finish = resolve;
        });
    },
    connectDeviceAccountAction: async () => ({}),
    discoverDeviceUnitsAction: async () => ({ units: [] }),
    reconnectDeviceAccountAction: async () => ({})
}));

const { ConnectDialog } = await import("@polaris-app/places/src/screens/devices/connect-dialog");

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    polled.length = 0;
    pollAnswer = { waiting: true };
    finished.mockClear();
});

async function flush(ms: number): Promise<void> {
    await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });
}

describe("the Smart Life QR sign-in", () => {
    it("waits, says it is moving the devices once confirmed, and asks no more", async () => {
        const onConnected = vi.fn();
        render(
            withMessages(
                <ConnectDialog
                    open
                    start="tuya-app"
                    reconnect={null}
                    onClose={() => {}}
                    onConnected={onConnected}
                />
            )
        );
        await flush(0);
        fireEvent.change(screen.getByRole("textbox", { name: "User Code from the app" }), {
            target: { value: "user-code" }
        });
        fireEvent.click(screen.getByRole("button", { name: "Show code" }));
        await flush(0);

        // Waiting: polled every two seconds, asking for an early answer.
        await flush(2_000);
        expect(polled).toHaveLength(1);
        expect(polled[0]).toMatchObject({ connection: "tuya-app", defer: true });
        expect(
            screen.getByText("Waiting for the scan and the confirmation in the app")
        ).toBeTruthy();

        // The app confirms: the next answer says the sign-in is stored.
        pollAnswer = { confirmed: true };
        await flush(2_000);
        expect(polled).toHaveLength(2);
        expect(finished).toHaveBeenCalledTimes(1);
        expect(screen.getByText("Signed in. Moving your devices over...")).toBeTruthy();

        // While the devices are read, nothing asks again and nothing runs out.
        await flush(150_000);
        expect(polled).toHaveLength(2);
        expect(screen.queryByRole("button", { name: /new code/i })).toBeNull();

        await act(async () => {
            finish({ devices: [], accounts: [] });
        });
        expect(onConnected).toHaveBeenCalledWith({ devices: [], accounts: [] });
        expect(finished).toHaveBeenCalledTimes(1);
    });
});
