// @vitest-environment jsdom
/**
 * Every `title` shows Polaris's own tooltip instead of the browser's grey box:
 * the text moves aside so the browser has nothing to draw, the element keeps
 * it for a screen reader, and one styled tooltip shows after a rest, inside
 * the window.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adoptTitle, listenForTitles, placeTooltip, titledFrom, TITLE_ATTRIBUTE, TITLE_DELAY_MS } from "../src/lib/title-tooltips";

describe("title tooltips", () => {
    let stop: () => void = () => undefined;
    beforeEach(() => {
        vi.useFakeTimers();
        document.body.innerHTML = "";
    });
    afterEach(() => {
        stop();
        vi.useRealTimers();
    });

    it("moves a title aside and keeps it as the name of an element with none", () => {
        document.body.innerHTML = `<button id="icon" title="Delete file"><svg></svg></button><button id="text" title="Removes it for good">Delete</button><button id="same" title="Save">Save</button>`;
        const icon = document.getElementById("icon")!;
        expect(adoptTitle(icon)).toBe("Delete file");
        expect(icon.hasAttribute("title")).toBe(false);
        expect(icon.getAttribute(TITLE_ATTRIBUTE)).toBe("Delete file");
        expect(icon.getAttribute("aria-label")).toBe("Delete file");

        const text = document.getElementById("text")!;
        adoptTitle(text);
        expect(text.getAttribute("aria-label")).toBeNull();
        expect(text.getAttribute("aria-description")).toBe("Removes it for good");

        // A title that repeats the text adds nothing for a screen reader.
        const same = document.getElementById("same")!;
        adoptTitle(same);
        expect(same.getAttribute("aria-description")).toBeNull();
    });

    it("finds the nearest titled element, and never an iframe's", () => {
        document.body.innerHTML = `<div title="Row"><span id="inner">x</span></div><iframe title="Preview"></iframe>`;
        expect(titledFrom(document.getElementById("inner"))?.getAttribute("title")).toBe("Row");
        expect(titledFrom(document.querySelector("iframe"))).toBeNull();
        expect(titledFrom(null)).toBeNull();
    });

    it("places the tooltip above, below when above has no room, and inside the window", () => {
        const view = { width: 800, height: 600 };
        const tip = { width: 100, height: 24 };
        expect(placeTooltip(new DOMRect(350, 300, 100, 30), tip, view)).toEqual({ left: 350, top: 270, side: "top" });
        expect(placeTooltip(new DOMRect(350, 10, 100, 30), tip, view)).toEqual({ left: 350, top: 46, side: "bottom" });
        expect(placeTooltip(new DOMRect(0, 300, 20, 30), tip, view).left).toBe(8);
        expect(placeTooltip(new DOMRect(790, 300, 20, 30), tip, view).left).toBe(692);
    });

    it("shows one styled tooltip after a rest, and hides it on leaving, a press or Escape", () => {
        document.body.innerHTML = `<button id="a" title="First"></button><button id="b" title="Second"></button><p id="plain">x</p>`;
        stop = listenForTitles(document);
        const a = document.getElementById("a")!;
        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        // The browser's own box has nothing to draw from the first moment.
        expect(a.hasAttribute("title")).toBe(false);
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
        vi.advanceTimersByTime(TITLE_DELAY_MS);
        const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(tip.textContent).toBe("First");
        expect(tip.hidden).toBe(false);

        // Moving to the next one shows it at once, in the same tooltip.
        document.getElementById("b")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
        expect(tip.textContent).toBe("Second");
        expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);

        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        expect(tip.hidden).toBe(true);

        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        vi.advanceTimersByTime(TITLE_DELAY_MS);
        expect(tip.hidden).toBe(false);
        document.dispatchEvent(new Event("pointerdown"));
        expect(tip.hidden).toBe(true);

        // Resting somewhere with no title shows nothing.
        document.getElementById("plain")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
        vi.advanceTimersByTime(TITLE_DELAY_MS * 2);
        expect(tip.hidden).toBe(true);
    });

    it("picks up a title set again after it was moved", () => {
        document.body.innerHTML = `<button id="a" title="Old"></button>`;
        stop = listenForTitles(document);
        const a = document.getElementById("a")!;
        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        document.dispatchEvent(new Event("pointerdown"));
        a.setAttribute("title", "New");
        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        vi.advanceTimersByTime(TITLE_DELAY_MS);
        expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("New");
        expect(a.getAttribute(TITLE_ATTRIBUTE)).toBe("New");
        expect(a.getAttribute("aria-label")).toBe("New");
    });
});
