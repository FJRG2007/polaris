// @vitest-environment jsdom

/**
 * The pin hint: shown only when the browser says Polaris is off the toolbar,
 * gone the moment it is pinned, with the steps of the browser it runs in.
 */

import { vi, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PinHintCard } from "../src/entrypoints/popup/pin-hint";
import {
    followPinned,
    pinStepsFor,
    readPinned,
    showPinHint,
    type ToolbarActionApi
} from "../src/lib/toolbar-pin";

type Listener = (change: { isOnToolbar?: boolean }) => void;

function eventApi(): { api: ToolbarActionApi; fire: Listener; listeners: Set<Listener> } {
    const listeners = new Set<Listener>();
    return {
        listeners,
        fire: (change) => listeners.forEach((listener) => listener(change)),
        api: {
            onUserSettingsChanged: {
                addListener: (listener) => listeners.add(listener),
                removeListener: (listener) => listeners.delete(listener)
            }
        }
    };
}

describe("reading the pin", () => {
    it("says what the browser says", async () => {
        expect(await readPinned({ getUserSettings: async () => ({ isOnToolbar: false }) })).toBe(false);
        expect(await readPinned({ getUserSettings: async () => ({ isOnToolbar: true }) })).toBe(true);
    });

    it("is unknown where the browser has no answer, or refuses", async () => {
        expect(await readPinned(undefined)).toBeNull();
        expect(await readPinned({})).toBeNull();
        expect(await readPinned({ getUserSettings: async () => ({}) })).toBeNull();
        expect(
            await readPinned({ getUserSettings: () => Promise.reject(new Error("no")) })
        ).toBeNull();
    });
});

describe("following the pin", () => {
    it("follows the change event, ignores changes to anything else, and stops", () => {
        const { api, fire, listeners } = eventApi();
        const seen: boolean[] = [];
        const stop = followPinned(api, (pinned) => seen.push(pinned));
        fire({ isOnToolbar: true });
        fire({});
        expect(seen).toEqual([true]);
        stop();
        expect(listeners.size).toBe(0);
    });

    it("reads again on focus where the browser has no change event", async () => {
        let pinned = false;
        let refocus: (() => void) | null = null;
        const seen: boolean[] = [];
        const stop = vi.fn();
        const unfollow = followPinned(
            { getUserSettings: async () => ({ isOnToolbar: pinned }) },
            (now) => seen.push(now),
            (read) => {
                refocus = read;
                return stop;
            }
        );
        pinned = true;
        refocus!();
        await vi.waitFor(() => expect(seen).toEqual([true]));
        unfollow();
        expect(stop).toHaveBeenCalled();
    });
});

describe("when the hint shows", () => {
    it("only when the browser said it is not pinned and nobody closed it", () => {
        expect(showPinHint(false, false)).toBe(true);
        expect(showPinHint(true, false)).toBe(false);
        expect(showPinHint(null, false)).toBe(false);
        expect(showPinHint(false, true)).toBe(false);
    });

    it("picks each browser's steps", () => {
        expect(pinStepsFor("firefox", "Chrome")).toBe("firefox");
        expect(pinStepsFor("chrome", "Edge")).toBe("edge");
        expect(pinStepsFor("chrome", "Brave")).toBe("chromium");
        expect(pinStepsFor("chrome", "Chrome")).toBe("chromium");
    });

    it("draws the steps and a dismiss, or nothing", () => {
        const markup = renderToStaticMarkup(
            <PinHintCard shown steps="edge" onDismiss={() => {}} />
        );
        expect(markup).toContain("Keep Polaris one click away");
        expect(markup).toContain("press the eye beside Polaris");
        expect(markup).toContain('aria-label="Dismiss"');
        expect(
            renderToStaticMarkup(<PinHintCard shown={false} steps="chromium" onDismiss={() => {}} />)
        ).toBe("");
    });
});
