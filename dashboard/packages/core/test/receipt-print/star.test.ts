/**
 * Golden bytes for the Star encoder, and for the dispatch that picks a
 * printer's language.
 *
 * Every expectation is written out from Star's StarPRNT / Line Mode command
 * specification (as ReceiptPrinterEncoder emits it for `star-prnt`), not
 * captured from the encoder, so a changed command byte fails here instead of
 * printing garbage on a real roll.
 */

import { describe, expect, it } from "vitest";
import * as print from "../../src/receipt-print/index.js";

const STAR_80: print.PrinterProfile = { paper: "80", codepage: "cp858", commandSet: "star" };
const STAR_RESET = [0x1b, 0x40, 0x18, 0x1b, 0x1d, 0x74, 4];

function star(blocks: print.PrintBlock[], profile: print.PrinterProfile = STAR_80): number[] {
    return Array.from(print.encodeStar({ blocks }, profile));
}

function ascii(text: string): number[] {
    return Array.from(text, (char) => char.charCodeAt(0));
}

describe("encodeStar", () => {
    it("starts from a reset, a cancel and Star's own code page number", () => {
        expect(star([{ type: "feed", lines: 2 }])).toEqual([...STAR_RESET, 0x1b, 0x61, 2]);
        expect(star([{ type: "feed", lines: 1 }], { ...STAR_80, codepage: "cp1252" }).slice(0, 7)).toEqual([0x1b, 0x40, 0x18, 0x1b, 0x1d, 0x74, 32]);
        expect(star([{ type: "feed", lines: 1 }], { ...STAR_80, codepage: "cp437" }).slice(0, 7)).toEqual([0x1b, 0x40, 0x18, 0x1b, 0x1d, 0x74, 1]);
        expect(star([{ type: "feed", lines: 1 }], { ...STAR_80, codepageNumber: 5 }).slice(0, 7)).toEqual([0x1b, 0x40, 0x18, 0x1b, 0x1d, 0x74, 5]);
    });

    it("prints PC850 as PC858, which Star carries and which has the euro", () => {
        const bytes = star([{ type: "text", text: "1,50 €" }], { ...STAR_80, codepage: "cp850" });
        expect(bytes.slice(0, 7)).toEqual(STAR_RESET);
        expect(bytes.slice(7)).toEqual([...ascii("1,50 "), 0xd5, 0x0a]);
    });

    it("prints Spanish accents, the n with a tilde, the inverted marks and the euro", () => {
        // CP858: ñ 0xA4, á 0xA0, é 0x82, í 0xA1, ó 0xA2, ú 0xA3, ¿ 0xA8, ¡ 0xAD, € 0xD5.
        expect(star([{ type: "text", text: "ñáéíóú¿¡€" }]).slice(7)).toEqual([0xa4, 0xa0, 0x82, 0xa1, 0xa2, 0xa3, 0xa8, 0xad, 0xd5, 0x0a]);
        // WPC1252: the same letters at their Latin-1 places, the euro at 0x80.
        expect(star([{ type: "text", text: "Ñaño €" }], { ...STAR_80, codepage: "cp1252" }).slice(7)).toEqual([0xd1, 0x61, 0xf1, 0x6f, 0x20, 0x80, 0x0a]);
    });

    it("turns styles on with Star's commands and off again in reverse", () => {
        expect(star([{ type: "text", text: "A", bold: true, underline: true, invert: true, size: "large" }]).slice(7)).toEqual([
            0x1b, 0x45, 0x1b, 0x2d, 1, 0x1b, 0x34, 0x1b, 0x69, 1, 1,
            0x41, 0x0a,
            0x1b, 0x69, 0, 0, 0x1b, 0x35, 0x1b, 0x2d, 0, 0x1b, 0x46
        ]);
        expect(star([{ type: "text", text: "A", size: "tall" }]).slice(7, 11)).toEqual([0x1b, 0x69, 1, 0]);
        expect(star([{ type: "text", text: "A", size: "wide" }]).slice(7, 11)).toEqual([0x1b, 0x69, 0, 1]);
    });

    it("lays a row out on the paper's columns like the ESC/POS encoder", () => {
        const bytes = star([{ type: "row", left: "Caña", right: "2,00" }], { ...STAR_80, paper: "58" });
        const line = bytes.slice(7, -1);
        expect(line).toHaveLength(32);
        expect(line.slice(0, 4)).toEqual([0x43, 0x61, 0xa4, 0x61]);
        expect(line.slice(-4)).toEqual(ascii("2,00"));
    });

    it("cuts after feeding to the cutter, partial unless told otherwise", () => {
        expect(star([{ type: "cut" }]).slice(7)).toEqual([0x1b, 0x64, 3]);
        expect(star([{ type: "cut", partial: false }]).slice(7)).toEqual([0x1b, 0x64, 2]);
    });

    it("opens the first drawer with BEL and the second with SUB", () => {
        expect(star([{ type: "drawer" }]).slice(7)).toEqual([0x07]);
        expect(star([{ type: "drawer", pin: 5 }]).slice(7)).toEqual([0x1a]);
    });

    it("encodes a QR code as model 2, level M, size capped at 8", () => {
        expect(star([{ type: "qr", data: "AB", size: 12 }]).slice(7)).toEqual([
            0x1b, 0x1d, 0x61, 1,
            0x1b, 0x1d, 0x79, 0x53, 0x30, 2,
            0x1b, 0x1d, 0x79, 0x53, 0x31, 1,
            0x1b, 0x1d, 0x79, 0x53, 0x32, 8,
            0x1b, 0x1d, 0x79, 0x44, 0x31, 0x00, 2, 0, 0x41, 0x42,
            0x1b, 0x1d, 0x79, 0x50,
            0x0a, 0x1b, 0x1d, 0x61, 0
        ]);
    });

    it("prints an image as 24-dot column bands", () => {
        // 8 x 2 dots: the first row all black, the second only the leftmost dot.
        const bits = btoa(String.fromCharCode(0xff, 0x80));
        const bytes = star([{ type: "image", width: 8, height: 2, bits, align: "left" }]).slice(7);
        const columns = [0xc0, 0, 0, ...Array.from({ length: 7 }, () => [0x80, 0, 0]).flat()];
        expect(bytes).toEqual([0x1b, 0x1d, 0x61, 0, 0x1b, 0x30, 0x1b, 0x58, 8, 0, ...columns, 0x0a, 0x0d, 0x1b, 0x7a, 1, 0x1b, 0x1d, 0x61, 0]);
    });

    it("ignores the buzzer, which Star drives from an external unit", () => {
        expect(star([{ type: "beep", times: 2 }]).slice(7)).toEqual([]);
    });
});

describe("encodeFor", () => {
    const blocks: print.PrintBlock[] = [{ type: "text", text: "Hola" }, { type: "cut" }];

    it("speaks ESC/POS unless the profile names another language", () => {
        expect(Array.from(print.encodeFor({ blocks }, { paper: "80", codepage: "cp858" }))).toEqual(Array.from(print.encodeEscPos({ blocks }, { paper: "80", codepage: "cp858" })));
        expect(Array.from(print.encodeFor({ blocks }, STAR_80))).toEqual(Array.from(print.encodeStar({ blocks }, STAR_80)));
    });

    it("feeds to the tear bar instead of cutting on a printer with no cutter", () => {
        const bytes = Array.from(print.encodeFor({ blocks }, { paper: "58", codepage: "cp858", cutter: false }));
        expect(bytes.slice(-3)).toEqual([0x1b, 0x64, print.TEAR_FEED_LINES]);
        expect(bytes).not.toContain(0x56);
    });

    it("makes a page job for a printer reached through its driver", () => {
        const bytes = print.encodeFor({ blocks: [...blocks, { type: "drawer" }, { type: "beep" }] }, { paper: "58", codepage: "cp858", commandSet: "page" });
        const job = print.decodePageJob(bytes);
        expect(job).toEqual({ kind: "page", paper: "58", columns: 32, blocks: [{ type: "text", text: "Hola" }] });
    });
});
