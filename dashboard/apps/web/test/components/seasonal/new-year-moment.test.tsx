// @vitest-environment jsdom

/**
 * The New Year on screen: the countdown, the greeting once a year per account,
 * never over a call or somebody typing, and still for less motion.
 */

import { withMessages } from "../../setup/i18n";
import { DEFAULT_NEW_YEAR_DESIGN } from "@polaris/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const seen = vi.fn(async (_year: number) => ({}));
vi.mock("@/app/(app)/account/preferences/seasonal-actions", () => ({
    seenNewYearAction: (year: number) => seen(year)
}));
let call: { session: object } | null = null;
vi.mock("@/app/(app)/chat/call-hold", () => ({ useHeldCall: () => call }));

const { GREETING_MS, NewYearMomentLayer } = await import("@/components/seasonal/new-year-moment");

const layer = (seenYear = 0) =>
    render(
        withMessages(<NewYearMomentLayer design={DEFAULT_NEW_YEAR_DESIGN} seenYear={seenYear} />)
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
