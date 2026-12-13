// @vitest-environment jsdom
/**
 * Every `title` shows Polaris's own tooltip instead of the browser's gray box:
 * the text moves aside so the browser has nothing to draw, the element keeps
 * it for a screen reader, and one styled tooltip shows after a rest, inside
 * the window.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    adoptTitle,
    listenForTitles,
    needsTooltip,
    placeTooltip,
    titledFrom,
    TITLE_ATTRIBUTE,
    TITLE_DELAY_MS
} from "../src/lib/title-tooltips";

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
        expect(icon.getAttribute("title")).toBe("");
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
        expect(placeTooltip(new DOMRect(350, 300, 100, 30), tip, view)).toEqual({
            left: 350,
            top: 270,
            side: "top"
        });
        expect(placeTooltip(new DOMRect(350, 10, 100, 30), tip, view)).toEqual({
            left: 350,
            top: 46,
            side: "bottom"
        });
        expect(placeTooltip(new DOMRect(0, 300, 20, 30), tip, view).left).toBe(8);
        // A toolbar right under the desktop app's 48px title bar: above would
        // be under the title bar, so it opens below; a browser has no inset.
        expect(placeTooltip(new DOMRect(350, 60, 100, 30), tip, view)).toMatchObject({
            top: 30,
            side: "top"
        });
        expect(placeTooltip(new DOMRect(350, 60, 100, 30), tip, view, 48)).toEqual({
            left: 350,
            top: 96,
            side: "bottom"
        });
        // Further down, above still has room below the title bar.
        expect(placeTooltip(new DOMRect(350, 300, 100, 30), tip, view, 48).side).toBe("top");
        expect(placeTooltip(new DOMRect(790, 300, 20, 30), tip, view).left).toBe(692);
    });

    it("shows one styled tooltip after a rest, and hides it on leaving, a press or Escape", () => {
        document.body.innerHTML = `<button id="a" title="First"></button><button id="b" title="Second"></button><p id="plain">x</p>`;
        stop = listenForTitles(document);
        const a = document.getElementById("a")!;
        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        // The browser's own box has nothing to draw from the first moment.
        expect(a.getAttribute("title")).toBe("");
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
        document
            .getElementById("plain")!
            .dispatchEvent(new Event("pointerover", { bubbles: true }));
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

    it("drops the moved text and what it named when the title is removed", async () => {
        document.body.innerHTML = `<button id="icon" title="Limit reached"><svg></svg></button><button id="text" title="Limit reached">Add</button>`;
        stop = listenForTitles(document);
        const icon = document.getElementById("icon")!;
        const text = document.getElementById("text")!;
        for (const element of [icon, text]) {
            element.dispatchEvent(new Event("pointerover", { bubbles: true }));
            document.dispatchEvent(new Event("pointerdown"));
        }
        expect(icon.getAttribute("aria-label")).toBe("Limit reached");
        expect(text.getAttribute("aria-description")).toBe("Limit reached");

        icon.removeAttribute("title");
        text.removeAttribute("title");
        await Promise.resolve();
        for (const element of [icon, text]) {
            expect(element.hasAttribute(TITLE_ATTRIBUTE)).toBe(false);
            expect(element.hasAttribute("aria-label")).toBe(false);
            expect(element.hasAttribute("aria-description")).toBe(false);
            expect(titledFrom(element)).toBeNull();
            element.dispatchEvent(new Event("pointerover", { bubbles: true }));
            vi.advanceTimersByTime(TITLE_DELAY_MS);
        }
        expect(document.querySelector<HTMLElement>('[role="tooltip"]')?.hidden ?? true).toBe(true);
    });

    it("follows a title changed or removed while its tooltip shows", async () => {
        document.body.innerHTML = `<button id="a" title="Old"></button>`;
        stop = listenForTitles(document);
        const a = document.getElementById("a")!;
        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        vi.advanceTimersByTime(TITLE_DELAY_MS);
        const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!;
        expect(tip.textContent).toBe("Old");

        a.setAttribute("title", "New");
        await Promise.resolve();
        expect(tip.textContent).toBe("New");
        expect(a.getAttribute("title")).toBe("");
        expect(a.getAttribute("aria-label")).toBe("New");

        a.removeAttribute("title");
        await Promise.resolve();
        expect(tip.hidden).toBe(true);
        expect(a.hasAttribute("aria-label")).toBe(false);
    });

    it("keeps an author's own label when the title goes", async () => {
        document.body.innerHTML = `<button id="a" aria-label="Save" title="Save"><svg></svg></button>`;
        stop = listenForTitles(document);
        const a = document.getElementById("a")!;
        a.dispatchEvent(new Event("pointerover", { bubbles: true }));
        a.removeAttribute("title");
        await Promise.resolve();
        expect(a.getAttribute("aria-label")).toBe("Save");
    });

    it("shows a title that repeats visible text only while that text is cut off", () => {
        document.body.innerHTML = `<span id="name" class="truncate" title="Quarterly report">Quarterly report</span><button id="icon" title="Delete"><svg></svg></button><button id="more" title="Removes it for good">Delete</button><p id="clamp"><span id="inner" title="Long note">Long note</span></p>`;
        const name = document.getElementById("name")!;
        const width = (element: Element, scroll: number, client: number) => {
            Object.defineProperty(element, "scrollWidth", { configurable: true, value: scroll });
            Object.defineProperty(element, "clientWidth", { configurable: true, value: client });
        };
        // Fits: nothing to add.
        width(name, 120, 120);
        expect(needsTooltip(name, "Quarterly report")).toBe(false);
        // An icon's name and a title that says more always show.
        expect(needsTooltip(document.getElementById("icon")!, "Delete")).toBe(true);
        expect(needsTooltip(document.getElementById("more")!, "Removes it for good")).toBe(true);
        // A wrapper that holds only this text and clips it counts.
        const inner = document.getElementById("inner")!;
        expect(needsTooltip(inner, "Long note")).toBe(false);
        width(document.getElementById("clamp")!, 300, 80);
        expect(needsTooltip(inner, "Long note")).toBe(true);

        stop = listenForTitles(document);
        const hover = () => {
            name.dispatchEvent(new Event("pointerover", { bubbles: true }));
            vi.advanceTimersByTime(TITLE_DELAY_MS);
            const tip = document.querySelector<HTMLElement>('[role="tooltip"]');
            const shown = tip && !tip.hidden ? tip.textContent : null;
            name.dispatchEvent(new Event("pointerout", { bubbles: true }));
            return shown;
        };
        expect(hover()).toBeNull();
        // Made narrower (a resize): measured again on the next hover.
        width(name, 120, 60);
        expect(hover()).toBe("Quarterly report");
        width(name, 120, 120);
        expect(hover()).toBeNull();
        // The text stays reachable for a screen reader either way.
        expect(name.textContent).toBe("Quarterly report");
    });

    it("shows an icon's title when its label is hidden at this width", () => {
        document.body.innerHTML = `<button id="fields" title="Fields"><svg></svg><span class="hidden sm:inline">Fields</span></button>`;
        const button = document.getElementById("fields")!;
        const drawn = (text: string) =>
            Object.defineProperty(button, "innerText", { configurable: true, value: text });
        drawn("");
        expect(needsTooltip(button, "Fields")).toBe(true);
        drawn("Fields");
        expect(needsTooltip(button, "Fields")).toBe(false);
    });
});
