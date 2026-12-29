/**
 * The game's end of the pairing: a phone already paired when the start screen
 * would open plays at once, with no pairing code drawn over it.
 */

// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
// @ts-expect-error the game's engine is plain JavaScript
import { StartScreen } from "../../../arcade/game/shared/start-screen.js";

function screenWith(connected: boolean, tv: boolean) {
    const onChoose = vi.fn();
    const request = vi.fn();
    const screen = new StartScreen({
        t: (key: string) => key,
        gamepad: () => ({ connected: false, padName: "" }),
        phone: { connected, failed: false, offer: null, request, onChange: () => {} },
        onOpenChange: () => {},
        onChoose,
        firstView: () => (tv ? "phone" : "main")
    });
    return { screen, onChoose, request };
}

describe("the start of a game with a phone already paired", () => {
    it("goes straight to the game on a TV", () => {
        const { screen, onChoose, request } = screenWith(true, true);
        screen.openAtStart();
        expect(onChoose).toHaveBeenCalledWith("phone");
        expect(request).not.toHaveBeenCalled();
    });
});
