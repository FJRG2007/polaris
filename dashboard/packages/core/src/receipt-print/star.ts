/**
 * A print document to Star Line Mode / StarPRNT bytes.
 *
 * Star's own command language, for a Star printer left in Star mode (TSP650II,
 * TSP700II, TSP800II, SP700, mC-Print and the TSP100IV in StarPRNT). The bytes
 * follow Star's "StarPRNT / Star Line Mode Command Specifications" as
 * ReceiptPrinterEncoder (Niels Leenheer, MIT) emits them for `star-prnt`:
 * `ESC @ CAN` reset, `ESC GS t` code page, `ESC E`/`ESC F` bold, `ESC -`
 * underline, `ESC 4`/`ESC 5` reverse, `ESC i` size, `ESC GS a` alignment,
 * `ESC GS y` QR, `ESC X` 24-dot column image, `ESC d` cut and `BEL`/`SUB` for
 * the two drawer outputs. Text is aligned with spaces, as in the ESC/POS
 * encoder, so the same layout prints on both.
 *
 * The TSP100 to TSP100III (futurePRNT) take graphics only and print nothing
 * from these commands: they print as a page, through their driver.
 */

import * as escpos from "./escpos.js";
import * as profiles from "./profile.js";
import * as codepage from "./codepage.js";
import type * as doc from "./document.js";

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;
const CR = 0x0d;

const ALIGN = { left: 0, center: 1, right: 2 } as const;
/** `ESC i n1 n2`: height expansion, then width expansion, each minus one. */
const SIZE = { normal: [0, 0], tall: [1, 0], wide: [0, 1], large: [1, 1] } as const;

/** Star's `ESC GS t` numbers. Star has no PC850, so PC850 prints as PC858 (the same page with the euro). */
export const STAR_CODEPAGE_NUMBER: Readonly<Record<codepage.Codepage, number>> = {
    cp437: 1,
    cp850: 4,
    cp858: 4,
    cp1252: 32
};

/** The page the text is encoded in: PC850 becomes PC858, which Star does carry. */
export function starPage(page: codepage.Codepage): codepage.Codepage {
    return page === "cp850" ? "cp858" : page;
}

function styleOn(style: escpos.Style): number[] {
    const out: number[] = [];
    if (style.bold) out.push(ESC, 0x45);
    if (style.underline) out.push(ESC, 0x2d, 1);
    if (style.invert) out.push(ESC, 0x34);
    if (style.size && style.size !== "normal") out.push(ESC, 0x69, ...SIZE[style.size]);
    return out;
}

function styleOff(style: escpos.Style): number[] {
    const out: number[] = [];
    if (style.size && style.size !== "normal") out.push(ESC, 0x69, 0, 0);
    if (style.invert) out.push(ESC, 0x35);
    if (style.underline) out.push(ESC, 0x2d, 0);
    if (style.bold) out.push(ESC, 0x46);
    return out;
}

function qr(data: string, size: number): number[] {
    const bytes = Array.from(new TextEncoder().encode(data));
    return [
        ESC, GS, 0x79, 0x53, 0x30, 2,
        ESC, GS, 0x79, 0x53, 0x31, 1,
        ESC, GS, 0x79, 0x53, 0x32, Math.min(8, Math.max(1, size)),
        ESC, GS, 0x79, 0x44, 0x31, 0x00, bytes.length & 0xff, (bytes.length >> 8) & 0xff, ...bytes,
        ESC, GS, 0x79, 0x50
    ];
}

/**
 * A row-major 1-bit image as Star's 24-dot column bands (`ESC X`): three bytes
 * per column, the top dot the high bit. Rows past the image's height are white.
 * Line spacing is set to the band (`ESC 0`) so the bands meet, and back to the
 * default (`ESC z 1`) after.
 */
export function starImage(block: Extract<doc.PrintBlock, { type: "image" }>, maxDots: number): number[] {
    if (block.width > maxDots) throw new RangeError(`image is ${block.width} dots wide, the paper prints ${maxDots}`);
    const bytesWide = block.width / 8;
    const data = escpos.decodeBits(block.bits);
    if (data.length !== bytesWide * block.height) {
        throw new RangeError(`image needs ${bytesWide * block.height} bytes of bits, got ${data.length}`);
    }
    const dot = (x: number, y: number) => (y < block.height ? (data[y * bytesWide + (x >> 3)]! >> (7 - (x & 7))) & 1 : 0);
    const out: number[] = [ESC, 0x30];
    for (let top = 0; top < block.height; top += 24) {
        out.push(ESC, 0x58, block.width & 0xff, block.width >> 8);
        for (let x = 0; x < block.width; x++) {
            for (let part = 0; part < 3; part++) {
                let byte = 0;
                for (let bit = 0; bit < 8; bit++) byte |= dot(x, top + part * 8 + bit) << (7 - bit);
                out.push(byte);
            }
        }
        out.push(LF, CR);
    }
    out.push(ESC, 0x7a, 1);
    return out;
}

/** The bytes for a whole document in Star's command set. */
export function encodeStar(document: doc.PrintDocument, profile: profiles.PrinterProfile): Uint8Array {
    const columns = profiles.columnsOf(profile);
    const page = starPage(profile.codepage);
    const number = profile.codepageNumber ?? STAR_CODEPAGE_NUMBER[profile.codepage];
    const out: number[] = [ESC, 0x40, 0x18, ESC, GS, 0x74, number];
    for (const block of document.blocks) {
        switch (block.type) {
            case "text":
            case "row":
            case "rule": {
                const style = escpos.styleOf(block);
                out.push(...styleOn(style));
                for (const line of escpos.blockLines(block, columns, page)) out.push(...codepage.encodeText(line, page), LF);
                out.push(...styleOff(style));
                break;
            }
            case "feed":
                out.push(ESC, 0x61, block.lines);
                break;
            case "qr":
                out.push(ESC, GS, 0x61, ALIGN[block.align ?? "center"], ...qr(block.data, block.size ?? 6), LF, ESC, GS, 0x61, 0);
                break;
            case "image":
                out.push(ESC, GS, 0x61, ALIGN[block.align ?? "center"], ...starImage(block, profiles.PRINT_DOTS[profile.paper]), ESC, GS, 0x61, 0);
                break;
            case "cut":
                // 2: feed to the cutter and cut through; 3: feed and leave a hinge.
                out.push(ESC, 0x64, block.partial === false ? 2 : 3);
                break;
            case "drawer":
                // BEL drives the first drawer output, SUB the second, at the pulse the printer is set to.
                out.push(block.pin === 5 ? 0x1a : 0x07);
                break;
            case "beep":
                // Star's buzzer is an optional external unit with its own command; a ticket prints without it.
                break;
        }
    }
    return Uint8Array.from(out);
}
