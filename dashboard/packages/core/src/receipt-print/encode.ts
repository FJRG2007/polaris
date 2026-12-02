/**
 * A document to what a printer takes, in the language its profile names:
 * ESC/POS bytes, Star bytes, or a page job for the operating system's driver.
 * A printer without a cutter (`cutter: false`) gets a feed to its tear bar
 * where a cut was asked for, so the last line clears the bar.
 */

import * as star from "./star.js";
import * as page from "./page.js";
import * as escpos from "./escpos.js";
import * as profiles from "./profile.js";
import type * as doc from "./document.js";

/** Lines fed instead of a cut, enough to clear a tear bar on the printers measured (TSP100, 58 mm compatibles). */
export const TEAR_FEED_LINES = 4;

export function forCutter(document: doc.PrintDocument, profile: profiles.PrinterProfile): doc.PrintDocument {
    if (profile.cutter !== false) return document;
    return { blocks: document.blocks.map((block) => (block.type === "cut" ? { type: "feed", lines: TEAR_FEED_LINES } : block)) };
}

export function encodeFor(document: doc.PrintDocument, profile: profiles.PrinterProfile): Uint8Array {
    const ready = forCutter(document, profile);
    const set = profiles.commandSetOf(profile);
    if (set === "star") return star.encodeStar(ready, profile);
    if (set === "page") return page.encodePageJob(ready, profile);
    return escpos.encodeEscPos(ready, profile);
}
