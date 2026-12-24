/**
 * BUG-0020: a link no route opened is said inside the window, never with the
 * system's alert box; the card only takes words shaped as the main process
 * sends them.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {}, clipboard: {}, BrowserWindow: {}, app: {} }));

const { linkNotice } = await import("../../src/main/open-external");
const { readLinkNotice } = await import("../../src/preload/link-notice");

describe("readLinkNotice", () => {
    it("takes what the main process sends", () => {
        const words = linkNotice("https://github.com/x");
        expect(readLinkNotice(words)).toEqual(words);
    });

    // BUG-0398: Windows refused to start the browser at all.
    it("says the system refused the start, and still offers the link to copy", () => {
        const words = linkNotice("https://store.example/app", true);
        expect(words.body).toMatch(/Windows didn't let Polaris start your browser/);
        expect(words.body).toMatch(/Copy the link/);
        expect(readLinkNotice(words)).toEqual(words);
        expect(linkNotice("mailto:someone@example.com", true).body).toMatch(/mail app/);
    });

    it("refuses anything else", () => {
        for (const raw of [null, "x", { url: "javascript:alert(1)", title: "a", body: "b" }, { url: "https://a", title: 1, body: "b" }, { url: "https://a", title: "t".repeat(201), body: "b" }])
            expect(readLinkNotice(raw)).toBeNull();
    });
});
