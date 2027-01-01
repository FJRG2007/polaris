// @vitest-environment jsdom

/** A game on screen keeps its keys: the desktop app is told, and a browser asks
 *  before the tab closes. */

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { useGameKeys } from "../../../../arcade/src/screens/kit/game-keys";

function Game() {
    useGameKeys();
    return null;
}

afterEach(() => {
    cleanup();
    delete (globalThis as { polarisDesktop?: unknown }).polarisDesktop;
});

it("holds the desktop app's shortcuts while mounted, and asks before the page goes", () => {
    const holdGameKeys = vi.fn(async () => true);
    (globalThis as { polarisDesktop?: unknown }).polarisDesktop = { holdGameKeys };
    const { unmount } = render(<Game />);
    expect(holdGameKeys).toHaveBeenLastCalledWith(true);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    unmount();
    expect(holdGameKeys).toHaveBeenLastCalledWith(false);
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
});

it("asks in a browser, and an older desktop app without it is left alone", () => {
    (globalThis as { polarisDesktop?: unknown }).polarisDesktop = {};
    render(<Game />);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
});
