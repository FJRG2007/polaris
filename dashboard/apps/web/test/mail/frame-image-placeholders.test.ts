// @vitest-environment jsdom

/**
 * A picture in a message holds a tinted place while it loads and keeps a
 * marked one when it fails, rather than a blank or the browser's broken icon.
 */

import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { frameDocument } from "@/app/(app)/mail/frame-document";

const ORIGIN = "https://polaris.example";

function drawn(body: string, showRemote: boolean) {
    const dom = new JSDOM(frameDocument(body, showRemote, "reader", ORIGIN), {
        runScripts: "dangerously"
    });
    dom.window.parent.postMessage = (() => undefined) as never;
    return dom.window;
}

describe("pictures in a message frame", () => {
    it("marks each picture as it arrives or fails", () => {
        const window = drawn(
            `<img id="a" src="${ORIGIN}/api/mail/image/1" width="600" height="300"><img id="b" src="${ORIGIN}/x">`,
            true
        );
        const a = window.document.getElementById("a")!;
        const b = window.document.getElementById("b")!;
        expect(a.hasAttribute("data-polaris-img")).toBe(false);
        a.dispatchEvent(new window.Event("load"));
        b.dispatchEvent(new window.Event("error"));
        expect(a.getAttribute("data-polaris-img")).toBe("ready");
        expect(b.getAttribute("data-polaris-img")).toBe("failed");
    });

    it("tints a loading or failed picture only when pictures are fetched", () => {
        const on = drawn("<p>hi</p>", true).document.querySelector("style")!.textContent ?? "";
        expect(on).toContain('img[data-polaris-img="failed"]');
        expect(on).toContain("img:not([data-polaris-img])");
        // With pictures off every one is blocked on purpose: no dashed boxes.
        const off = drawn("<p>hi</p>", false).document.querySelector("style")!.textContent ?? "";
        expect(off).not.toContain("data-polaris-img");
    });
});
