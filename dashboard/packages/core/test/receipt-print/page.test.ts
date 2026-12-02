/**
 * The page a ticket becomes for a printer reached through its driver: the same
 * columns as on a thermal roll, every text escaped, sized to the roll.
 */

import { describe, expect, it } from "vitest";
import * as print from "../../src/receipt-print/index.js";

const job = (blocks: print.PrintBlock[], paper: print.PaperWidth = "80"): print.PageJob => print.pageJob({ blocks }, { paper, codepage: "cp858" });

describe("page jobs", () => {
    it("round-trip through bytes and refuse anything else", () => {
        const made = job([{ type: "text", text: "Caña 1,50 €" }]);
        expect(print.decodePageJob(print.encodePageJob({ blocks: made.blocks }, { paper: "80", codepage: "cp858" }))).toEqual(made);
        expect(print.decodePageJob(new TextEncoder().encode("not json"))).toBeNull();
        expect(print.decodePageJob(new Uint8Array([0x1b, 0x40]))).toBeNull();
        expect(print.decodePageJob(new TextEncoder().encode(JSON.stringify({ ...made, extra: 1 })))).toBeNull();
    });

    it("keeps the roll's columns: 32 on 58 mm, 48 on 80 mm", () => {
        expect(job([{ type: "rule" }], "58").columns).toBe(32);
        expect(job([{ type: "rule" }], "80").columns).toBe(48);
    });
});

describe("renderPage", () => {
    it("prints Spanish text and the euro as they are, never as a code page would", () => {
        const { html } = print.renderPage(job([{ type: "text", text: "Niño ¿Qué? 1,50 €" }]));
        expect(html).toContain("Niño ¿Qué? 1,50 €");
    });

    it("escapes every text, so a ticket cannot carry markup", () => {
        const { html } = print.renderPage(job([{ type: "text", text: "<img src=x onerror=alert(1)> & \"q\"" }]));
        expect(html).not.toContain("<img");
        expect(html).toContain("&#60;img src=x onerror=alert(1)&#62; &#38; &#34;q&#34;");
    });

    it("wraps a row on the paper's columns with the amount flush right", () => {
        const { html } = print.renderPage(job([{ type: "row", left: "Tortilla de patatas con cebolla", right: "12,50" }], "58"));
        const lines = [...html.matchAll(/<div class="l">([^<]*)<\/div>/g)].map((match) => match[1]!);
        expect(lines).toEqual(["Tortilla de patatas con", `cebolla${" ".repeat(20)}12,50`]);
        expect(lines[1]).toHaveLength(32);
    });

    it("sizes the font so the columns fill the printable width of the roll", () => {
        expect(print.renderPage(job([{ type: "rule" }], "80")).css).toContain("width:72mm");
        expect(print.renderPage(job([{ type: "rule" }], "58")).css).toContain("width:48mm");
        // 72 mm / 48 columns / 0.6 em per character.
        expect(print.renderPage(job([{ type: "rule" }], "80")).css).toContain("font-size:2.500mm");
    });

    it("draws a QR code and an image as vectors", () => {
        const { html } = print.renderPage(job([{ type: "qr", data: "https://example.test/r/1" }, { type: "image", width: 8, height: 1, bits: btoa(String.fromCharCode(0xf0)) }]));
        expect(html.match(/<svg/g)).toHaveLength(2);
        expect(html).toContain('<path d="M0 0h4v1h-4z"/>');
    });

    it("makes a whole document for a driver with an escaped title", () => {
        const page = print.renderPageDocument(job([{ type: "text", text: "Hola" }]), "Mesa <5>");
        expect(page.startsWith("<!doctype html>")).toBe(true);
        expect(page).toContain("<title>Mesa &#60;5&#62;</title>");
    });
});
