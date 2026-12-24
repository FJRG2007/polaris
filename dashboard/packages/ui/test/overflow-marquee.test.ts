// @vitest-environment jsdom

/**
 * A menu option too long for its menu slides sideways while it is active,
 * like Discord's pickers, instead of staying cut at "..." - and only the text
 * that is actually cut moves.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    MARQUEE_HOLD_END,
    MARQUEE_HOLD_START,
    MARQUEE_SPEED,
    cutTexts,
    installOverflowMarquee,
    marqueeOffset,
    resetOverflowMarquee
} from "../src/lib/overflow-marquee";

/** A `truncate` span whose text is `inner` px wide in an `outer` px box. */
function truncated(inner: number, outer: number): HTMLSpanElement {
    const span = document.createElement("span");
    span.style.overflow = "hidden";
    span.style.whiteSpace = "nowrap";
    span.style.textOverflow = "ellipsis";
    Object.defineProperty(span, "scrollWidth", { configurable: true, value: inner });
    Object.defineProperty(span, "clientWidth", { configurable: true, value: outer });
    return span;
}

function row(...children: HTMLElement[]): HTMLDivElement {
    const element = document.createElement("div");
    element.setAttribute("role", "menuitem");
    element.append(...children);
    document.body.append(element);
    return element;
}

describe("marqueeOffset", () => {
    const distance = 80;
    const travel = (distance / MARQUEE_SPEED) * 1000;

    it("holds the start, slides to the end, holds it, and slides back", () => {
        expect(marqueeOffset(0, distance)).toBe(0);
        expect(marqueeOffset(MARQUEE_HOLD_START - 1, distance)).toBe(0);
        expect(marqueeOffset(MARQUEE_HOLD_START + travel / 2, distance)).toBeCloseTo(distance / 2);
        expect(marqueeOffset(MARQUEE_HOLD_START + travel + 1, distance)).toBe(distance);
        const back = MARQUEE_HOLD_START + travel + MARQUEE_HOLD_END;
        expect(marqueeOffset(back + travel / 2, distance)).toBeCloseTo(distance / 2);
    });

    it("goes round again after a whole cycle", () => {
        const cycle = MARQUEE_HOLD_START + travel + MARQUEE_HOLD_END + travel;
        expect(marqueeOffset(cycle + MARQUEE_HOLD_START + travel / 4, distance)).toBeCloseTo(distance / 4);
    });

    it("never moves text that fits", () => {
        expect(marqueeOffset(5000, 0)).toBe(0);
    });
});

describe("cutTexts", () => {
    afterEach(() => document.body.replaceChildren());

    it("finds only the clipped single-line text that is wider than its box", () => {
        const long = truncated(300, 120);
        const fits = truncated(100, 120);
        const wrapping = truncated(300, 120);
        wrapping.style.whiteSpace = "normal";
        expect(cutTexts(row(long, fits, wrapping))).toEqual([long]);
    });
});

describe("installOverflowMarquee", () => {
    let frames: FrameRequestCallback[] = [];

    beforeEach(() => {
        frames = [];
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
        vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
        vi.spyOn(performance, "now").mockReturnValue(0);
        installOverflowMarquee();
    });

    afterEach(() => {
        resetOverflowMarquee();
        document.body.replaceChildren();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    function runFrame(at: number) {
        const pending = frames;
        frames = [];
        for (const callback of pending) callback(at);
    }

    it("slides a cut option while the pointer is on it and puts it back when it leaves", () => {
        const label = truncated(200, 120);
        const option = row(label);
        label.dispatchEvent(new Event("pointerover", { bubbles: true }));
        expect(label.style.textOverflow).toBe("clip");

        const travel = (80 / MARQUEE_SPEED) * 1000;
        runFrame(MARQUEE_HOLD_START + travel + 10);
        expect(label.scrollLeft).toBe(80);

        document.body.dispatchEvent(new Event("pointerover", { bubbles: true }));
        expect(label.scrollLeft).toBe(0);
        expect(label.style.textOverflow).toBe("ellipsis");
        expect(option.isConnected).toBe(true);
    });

    it("follows keyboard focus to the next option", () => {
        const first = truncated(200, 120);
        const second = truncated(260, 120);
        row(first);
        row(second);
        first.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        second.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        expect(first.style.textOverflow).toBe("ellipsis");
        expect(second.style.textOverflow).toBe("clip");
    });

    it("leaves an option that fits alone", () => {
        const label = truncated(100, 120);
        row(label);
        label.dispatchEvent(new Event("pointerover", { bubbles: true }));
        expect(label.style.textOverflow).toBe("ellipsis");
        expect(frames).toHaveLength(0);
    });

    it("lays the whole text out instead of moving it under reduced motion", () => {
        vi.stubGlobal("matchMedia", () => ({ matches: true }));
        const label = truncated(200, 120);
        const option = row(label);
        label.dispatchEvent(new Event("pointerover", { bubbles: true }));
        expect(label.style.whiteSpace).toBe("normal");
        expect(option.style.height).toBe("auto");
        expect(frames).toHaveLength(0);

        document.body.dispatchEvent(new Event("pointerover", { bubbles: true }));
        expect(label.style.whiteSpace).toBe("nowrap");
        expect(option.style.height).toBe("");
    });
});
