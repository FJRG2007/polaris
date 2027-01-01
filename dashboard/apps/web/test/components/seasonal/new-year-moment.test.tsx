// @vitest-environment jsdom

/**
 * The New Year on screen: the countdown, the greeting once a year per account,
 * never over a call or somebody typing, and still for less motion.
 */

import { withMessages } from "../../setup/i18n";
import { DEFAULT_NEW_YEAR_DESIGN, DEFAULT_SEASON_CALENDAR } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const seen = vi.fn(async (_year: number) => ({}));
vi.mock("@/app/(app)/account/preferences/seasonal-actions", () => ({
    seenNewYearAction: (year: number) => seen(year)
}));
let call: { session: object } | null = null;
vi.mock("@/app/(app)/chat/call-hold", () => ({ useHeldCall: () => call }));
const sounds = vi.hoisted(() => ({
    tick: vi.fn(),
    chimes: vi.fn((_bells: boolean) => () => undefined),
    rocket: vi.fn()
}));
vi.mock("@/lib/new-year-sounds", () => ({
    BELLS: 12,
    BELL_GAP_S: 1.1,
    ROCKET_CLIMB_S: 0.6,
    playNewYearTick: sounds.tick,
    playNewYearChimes: sounds.chimes,
    playNewYearRocket: sounds.rocket
}));

const { GREETING_MS, NewYearMomentLayer } = await import("@/components/seasonal/new-year-moment");

const layer = (seenYear = 0, mutedPacks: string[] = []) =>
    render(
        withMessages(
            <NewYearMomentLayer
                design={DEFAULT_NEW_YEAR_DESIGN}
                seenYear={seenYear}
                mutedPacks={mutedPacks}
                calendar={DEFAULT_SEASON_CALENDAR}
            />
        )
    );
const shown = () => document.querySelector("[data-new-year]");
const later = (ms: number) => act(() => vi.advanceTimersByTime(ms));

function reduceMotion(matches: boolean) {
    window.matchMedia = (() => ({ matches })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 1, 0, 0, 1));
    call = null;
    seen.mockClear();
    sounds.tick.mockClear();
    sounds.chimes.mockClear();
    sounds.rocket.mockClear();
    reduceMotion(false);
    const items = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
        value: {
            getItem: (key: string) => items.get(key) ?? null,
            setItem: (key: string, value: string) => void items.set(key, value)
        },
        configurable: true
    });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.body.innerHTML = "";
});

describe("the countdown", () => {
    it("waits in the corner, takes the screen for the last minute, then greets", () => {
        vi.setSystemTime(new Date(2026, 11, 31, 23, 50));
        layer();
        expect(shown()?.hasAttribute("data-compact")).toBe(true);
        later(9 * 60_000);
        expect(shown()?.getAttribute("data-new-year")).toBe("countdown");
        expect(shown()?.hasAttribute("data-compact")).toBe(false);
        later(60_000);
        expect(shown()?.getAttribute("data-new-year")).toBe("greeting");
        expect(screen.getByText("Happy New Year 2027!")).toBeDefined();
    });
});

describe("the corner card", () => {
    it("stays under menus and dialogs and lets presses through all but its buttons", () => {
        vi.setSystemTime(new Date(2026, 11, 31, 23, 50));
        layer();
        const classes = shown()!.classList;
        // Menus, popovers, selects and dialogs are z-50, the app's bars z-40.
        expect(classes.contains("z-30")).toBe(true);
        expect(classes.contains("pointer-events-none")).toBe(true);
        const close = shown()!.querySelector("button")!;
        expect(close.classList.contains("pointer-events-auto")).toBe(true);
    });
});

describe("the greeting", () => {
    it("closes on Escape and is remembered for the year", () => {
        layer();
        expect(document.querySelectorAll(".new-year-confetti span").length).toBeGreaterThan(0);
        act(() => void fireEvent.keyDown(window, { key: "Escape" }));
        expect(shown()).toBeNull();
        expect(seen).toHaveBeenCalledWith(2027);
    });

    it("leaves by itself", () => {
        layer();
        later(GREETING_MS + 1000);
        expect(shown()).toBeNull();
        expect(seen).toHaveBeenCalledTimes(1);
    });

    it("is not repeated to an account already greeted this year", () => {
        layer(2027);
        expect(shown()).toBeNull();
    });

    it("stays out of a call", () => {
        call = { session: {} };
        layer();
        expect(shown()).toBeNull();
    });

    it("stays in the corner while somebody is typing or a dialog is open", () => {
        const field = document.body.appendChild(document.createElement("input"));
        field.focus();
        layer();
        expect(shown()?.hasAttribute("data-compact")).toBe(true);
        expect(document.activeElement).toBe(field);
    });

    it("throws no confetti for somebody who asked for less motion", () => {
        reduceMotion(true);
        layer();
        expect(shown()).not.toBeNull();
        expect(document.querySelector(".new-year-confetti")).toBeNull();
    });
});

describe("what it sounds like and what it offers", () => {
    it("ticks the last ten seconds, then rings the twelve bells at midnight", () => {
        vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 30));
        layer();
        later(19_000);
        expect(sounds.tick).not.toHaveBeenCalled();
        for (let second = 0; second < 10; second += 1) later(1000);
        expect(sounds.tick).toHaveBeenCalledWith(1);
        expect(sounds.tick.mock.calls.length).toBeGreaterThanOrEqual(9);
        later(1500);
        expect(sounds.chimes).toHaveBeenCalledWith(true);
    });

    it("skips the bells for somebody arriving later in the day, and still sets off the show", () => {
        vi.setSystemTime(new Date(2027, 0, 1, 11, 0));
        layer();
        expect(sounds.chimes).toHaveBeenCalledWith(false);
        later(2000);
        expect(sounds.rocket).toHaveBeenCalled();
    });

    it("is silent with the New Year sounds turned off, fireworks and all", () => {
        layer(0, ["newYear-2026"]);
        later(5000);
        expect(sounds.chimes).not.toHaveBeenCalled();
        expect(sounds.rocket).not.toHaveBeenCalled();
        expect(shown()).not.toBeNull();
    });

    it("launches a firework where the sky is tapped instead of closing", () => {
        layer();
        sounds.rocket.mockClear();
        act(() => void fireEvent.pointerDown(shown()!, { clientX: 10, clientY: 10, button: 0 }));
        act(() => void fireEvent.click(shown()!, { clientX: 10, clientY: 10, detail: 1 }));
        expect(shown()).not.toBeNull();
        expect(sounds.rocket).toHaveBeenCalledTimes(1);
        // The rocket is drawn on the press itself, before the bang.
        expect(document.querySelectorAll(".new-year-rocket").length).toBe(1);
        later(700);
        expect(document.querySelectorAll(".new-year-rocket").length).toBe(0);
        expect(document.querySelectorAll(".new-year-firework").length).toBeGreaterThan(0);
    });

    it("links to the year just ended in review, and closing that way counts as seen", () => {
        layer();
        const link = screen.getByRole("link", { name: /2026/ });
        expect(link.getAttribute("href")).toBe("/year?year=2026");
        act(() => void fireEvent.click(link));
        expect(seen).toHaveBeenCalledWith(2027);
    });
});
