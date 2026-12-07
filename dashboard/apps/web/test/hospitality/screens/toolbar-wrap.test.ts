/**
 * A toolbar's action group that keeps `shrink-0` holds its max-content width,
 * so its own `flex-wrap` never wraps and the last button ("Edit floor") runs
 * off a 360 px phone. Every hospitality screen is swept: a group of buttons
 * pushed to the end shrinks to the row and wraps inside it.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = path.resolve(__dirname, "../../../../hospitality/src/screens");
const screens = fs.readdirSync(dir).filter((f) => f.endsWith(".tsx")).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")] as const);

describe("hospitality toolbars at 360 px", () => {
    it("never pins an end-aligned action group at its full width", () => {
        const offenders = screens.filter(([, src]) => /className="ms-auto flex shrink-0/.test(src)).map(([f]) => f);
        expect(offenders).toEqual([]);
    });

    it("never pairs shrink-0 with flex-wrap on a row, which then cannot wrap", () => {
        const offenders = screens.flatMap(([f, src]) => [...src.matchAll(/className="([^"]*)"/g)].filter((m) => /(^| )flex( |$)/.test(m[1]) && /\bshrink-0\b/.test(m[1]) && /\bflex-wrap\b/.test(m[1]) && !/\bmin-w-0\b/.test(m[1])).map((m) => `${f}: ${m[1]}`));
        expect(offenders).toEqual([]);
    });

    it("lets the floor toolbar, the zoom buttons and a reservation's actions wrap", () => {
        const read = (f: string) => screens.find(([n]) => n === f)![1];
        expect(read("service-screen.tsx")).toContain("ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1");
        expect(read("floor-plan.tsx")).toContain("ms-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1");
        expect(read("reservations-screen.tsx")).toContain("flex min-w-0 max-w-full flex-wrap gap-2");
    });
});
