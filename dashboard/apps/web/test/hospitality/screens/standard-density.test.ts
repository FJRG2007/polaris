/**
 * BUG-0197. The standard view on a desk draws every control at Polaris's own
 * density; the 44 px and 56 px floors belong to touch mode and the basic view
 * only (`screens/touch.ts`). Before: about a hundred buttons, rows, fields and
 * switch rows carried a bare `min-h-11`, `h-11`, `min-h-14` or `size="lg"`, and
 * `WIDE` grew the service bar to 48 px on any 1920 px monitor, so the standard
 * view looked like the basic one.
 *
 * Every hospitality source is scanned: a large size is only allowed behind a
 * variant (`[html[data-hosp-touch=on]_&]:min-h-11`), or on a line named below
 * with the reason it is content rather than a control.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TOUCH, TOUCH_ROW, TOUCH_TALL, WIDE, WIDE_ICON } from "@polaris-app/hospitality/src/screens/touch";

const src = path.resolve(__dirname, "../../../../hospitality/src");

/** A large size with no variant in front of it: the start of a class list, or after a space, quote or backtick. */
const BARE = /(?<=^|[\s"'`])(min-h-(?:11|12|14|16)|h-(?:11|12|14|16)|min-w-(?:11|14)|size-(?:11|12|14))(?=$|[\s"'`])/g;
const LARGE_BUTTON = /size="lg"/g;

/** Pages a guest opens on their own phone or a self-order kiosk, never the staff's standard view. */
const GUEST_PAGES = new Set(["self-order.tsx", "public-menu.tsx", "kiosk-screen.tsx", "receipt-page.tsx", "invoice-request.tsx", "pickup-status.tsx"]);

/** Deliberate exceptions: content, not a control, or a size already gated in code. Each must still match. */
const ALLOWED: ReadonlyArray<{ file: string; line: string; why: string }> = [
    { file: "screens/expo-screen.tsx", line: '? "min-h-14 py-3 text-lg 2xl:text-2xl"', why: "pass ticket lines, read from a wall screen, basic view" },
    { file: "screens/expo-screen.tsx", line: ': "min-h-11 py-2 2xl:min-h-14 2xl:text-2xl"', why: "pass ticket lines, read from a wall screen" },
    { file: "screens/kitchen-screen.tsx", line: '? "min-h-14 py-3 text-lg 2xl:text-2xl"', why: "kitchen ticket lines, read from a wall screen, basic view" },
    { file: "screens/kitchen-screen.tsx", line: ': "min-h-11 py-2 2xl:min-h-14 2xl:text-2xl"', why: "kitchen ticket lines, read from a wall screen" },
    { file: "screens/menu-screen.tsx", line: 'props.basic ? "h-12 text-base"', why: "basic view only" },
    { file: "screens/product-search.tsx", line: 'props.large && "h-12 pe-12 text-base"', why: "basic view only (large={basic})" },
    { file: "screens/product-search.tsx", line: 'props.large ? "size-11" : "size-7"', why: "basic view only (large={basic})" },
    { file: "screens/product-search.tsx", line: 'props.large && "size-12"', why: "basic view only (large={basic})" },
    { file: "screens/image-library-dialog.tsx", line: "relative block aspect-square w-full min-h-11", why: "an image tile, square by its width" },
    { file: "screens/service-screen.tsx", line: '"min-h-16 overflow-y-auto border-t', why: "the order lines pane, layout not a control" },
    { file: "screens/set-menu-picker.tsx", line: '"h-auto min-h-16 min-w-0 flex-col items-start gap-0.5 py-2"', why: "a dish tile with name and supplement, like the product tiles" },
    { file: "screens/pin-pad.tsx", line: 'size="lg" className={`text-xl ${TOUCH_TALL}`}', why: "the design system's large size keeps the key out of the page floor for h-8 buttons, so TOUCH_TALL reaches 56 px by hand" },
    { file: "screens/pin-pad.tsx", line: 'size="lg" className={TOUCH_TALL}', why: "as above, the erase key" },
    { file: "screens/staff-gate.tsx", line: 'size="lg" className={TOUCH_TALL}', why: "the PIN pad's submit, as above" },
    { file: "screens/order-dialogs.tsx", line: 'size="lg" className={`text-xl ${TOUCH_TALL}`}', why: "the open price keypad's keys, built like the PIN pad's" },
    { file: "screens/order-dialogs.tsx", line: 'size="lg" className={TOUCH_TALL}', why: "the open price keypad's erase key, as above" },
    { file: "screens/clock-screen.tsx", line: 'size="lg"', why: "the punch buttons: 36 px on a desk, PUNCH makes them 64 px by hand" }
];

function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sources(full);
        return /\.tsx?$/.test(entry.name) ? [full] : [];
    });
}

function relative(file: string): string {
    return path.relative(src, file).split(path.sep).join("/");
}

describe("hospitality standard view density", () => {
    it("never sizes a control large outside touch mode and the basic view", () => {
        const found: string[] = [];
        const used = new Set<string>();
        for (const file of sources(src)) {
            const name = relative(file);
            if (name === "screens/touch.ts" || GUEST_PAGES.has(path.basename(file))) continue;
            fs.readFileSync(file, "utf8").split("\n").forEach((line, i) => {
                // A loading placeholder takes the height of what it stands for.
                if (line.includes("<Skeleton")) return;
                const hits = [...line.matchAll(BARE), ...line.matchAll(LARGE_BUTTON)];
                if (hits.length === 0) return;
                const allowed = ALLOWED.find((a) => a.file === name && line.includes(a.line));
                if (allowed) used.add(`${allowed.file}|${allowed.line}`);
                else found.push(`${name}:${i + 1}: ${hits.map((h) => h[0]).join(", ")}`);
            });
        }
        expect(found).toEqual([]);
        // An exception that no longer matches anything is removed, not left to excuse a new hit.
        expect(ALLOWED.filter((a) => !used.has(`${a.file}|${a.line}`))).toEqual([]);
    });

    it("keeps every floor and the wide-screen growth behind touch mode or the basic view", () => {
        for (const classes of [TOUCH, TOUCH_ROW, TOUCH_TALL, WIDE, WIDE_ICON])
            for (const c of classes.split(" ")) expect(c).toMatch(/^\[(?:@media\(any-pointer:coarse\)\]:\[)?html/);
        expect(WIDE).toContain("[html[data-hosp-touch=on]_&]:2xl:h-12");
        expect(WIDE).toContain("[html[data-hosp-view=basic]_&]:2xl:h-12");
        expect(TOUCH_ROW).toContain("[html[data-hosp-touch=on]_&]:min-h-11");
        expect(TOUCH_ROW).toContain("[html[data-hosp-view=basic]_body_&]:min-h-14");
        expect(TOUCH_TALL).toContain("[html[data-hosp-touch=on]_&]:min-h-14");
        expect(TOUCH_TALL).toContain("[html[data-hosp-view=basic]_body_&]:min-h-14");
    });

    it("draws the segmented controls at the design system's default size on a desk", () => {
        for (const file of ["screens/view-menu.tsx", "screens/pricing-panel.tsx"]) {
            const text = fs.readFileSync(path.join(src, file), "utf8");
            expect(text).toContain('size={handSized ? "lg" : "md"}');
        }
    });
});
