// @vitest-environment jsdom

/**
 * The now-playing card of a television: it stops looking live when the reads
 * stop answering, waits for the TV to report before believing a read after a
 * press, and sends the location a fenced grant asks for.
 */

import "@/components/app-host/client";
import { MessagesWrapper } from "../../setup/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const actions = vi.hoisted(() => ({
    nowPlayingAction: vi.fn(),
    nowPlayingCommandAction: vi.fn()
}));

vi.mock("@polaris-app/places/src/screens/devices/now-playing-actions", () => actions);

import { NowPlayingCard } from "@polaris-app/places/src/screens/devices/now-playing-card";

const playing = {
    app: "com.example.video",
    appName: "Video",
    title: "A film",
    subtitle: "",
    state: "playing" as const,
    positionMs: 5_000,
    durationMs: 60_000,
    speed: 1,
    actions: ["play" as const, "pause" as const],
    artworkId: null,
    artwork: null
};

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const open = async () => {
    render(<NowPlayingCard deviceId="tv1" />, { wrapper: MessagesWrapper });
    await wait(0);
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    actions.nowPlayingAction.mockResolvedValue({ playing });
    actions.nowPlayingCommandAction.mockResolvedValue({});
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("now playing card", () => {
    it("disables the controls on a refused read, and recovers", async () => {
        await open();
        actions.nowPlayingAction.mockResolvedValue({ error: "You cannot operate that" });
        await wait(5_000);
        expect(screen.getByRole("alert").textContent).toBe("Connection lost. Retrying.");
        expect(button("Pause").disabled).toBe(true);

        actions.nowPlayingAction.mockResolvedValue({ playing });
        await wait(5_000);
        expect(screen.queryByRole("alert")).toBeNull();
        expect(button("Pause").disabled).toBe(false);
    });

    it("gives a lost request one more try", async () => {
        await open();
        actions.nowPlayingAction.mockRejectedValue(new Error("offline"));
        await wait(5_000);
        expect(screen.queryByRole("alert")).toBeNull();
        await wait(5_000);
        expect(button("Pause").disabled).toBe(true);
    });

    it("keeps what a press shows until the TV had time to report it", async () => {
        await open();
        await wait(4_000);
        await act(async () => fireEvent.click(button("Pause")));
        // The periodic read a second later still carries the old state.
        await wait(1_500);
        expect(button("Play")).toBeTruthy();
        actions.nowPlayingAction.mockResolvedValue({ playing: { ...playing, state: "paused" } });
        await wait(2_500);
        expect(button("Play")).toBeTruthy();
    });

    it("drops the error of a press once something else plays", async () => {
        await open();
        actions.nowPlayingCommandAction.mockResolvedValue({ error: "No longer playing" });
        await act(async () => fireEvent.click(button("Pause")));
        await wait(0);
        expect(screen.getByRole("alert").textContent).toBe("No longer playing");
        actions.nowPlayingAction.mockResolvedValue({ playing: { ...playing, title: "Next" } });
        await wait(5_000);
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("asks where the browser is when the press needs it", async () => {
        vi.stubGlobal("navigator", {
            geolocation: {
                getCurrentPosition: (done: (position: unknown) => void) =>
                    done({ coords: { latitude: 1, longitude: 2, accuracy: 10 } })
            }
        });
        actions.nowPlayingCommandAction
            .mockResolvedValueOnce({ error: "Allow your location", nearby: "unasked" })
            .mockResolvedValueOnce({});
        await open();
        await act(async () => fireEvent.click(button("Pause")));
        await wait(0);
        expect(actions.nowPlayingCommandAction).toHaveBeenCalledTimes(2);
        expect(actions.nowPlayingCommandAction.mock.calls[1]![2]).toMatchObject({ latitude: 1 });
        expect(screen.queryByRole("alert")).toBeNull();
    });
});
