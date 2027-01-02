// @vitest-environment jsdom

/** Ribbon run on this device: steered by keys, ended by a wall, started again. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { LivePlay } from "../../../../arcade/src/screens/live/play";
import { localSession } from "../../../../arcade/src/screens/live/session";
import { parseLiveOptions } from "../../../../arcade/src/lib/live/options";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@polaris/app-host/client", () => ({ hostUi: {} }));
vi.mock("../../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("the garden screen", () => {
    it("runs a ribbon into the wall, shows how it ended and starts again", () => {
        vi.useFakeTimers();
        const session = localSession("snake", parseLiveOptions("snake", {})!, ["Ana"]);
        const input = vi.spyOn(session, "input");
        render(<LivePlay kind="snake" session={session} />);
        fireEvent.keyDown(document.body, { key: "ArrowUp" });
        expect(input).toHaveBeenCalledWith(0, { dir: 0 });
        act(() => void vi.advanceTimersByTime(10_000));
        // A first run may also set a best score, which titles the end "new best".
        expect(screen.getByText(/^live\.(snakeOver|newBest)$/)).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "live.again" }));
        act(() => void vi.advanceTimersByTime(100));
        expect(screen.queryByText(/^live\.(snakeOver|newBest)$/)).toBeNull();
    });
});
