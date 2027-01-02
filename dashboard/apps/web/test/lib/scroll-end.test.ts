import { describe, expect, it } from "vitest";
import { belowView, leftTheEnd } from "@/lib/scroll-end";

const SLACK = 60;
const end = { top: 3200, height: 4000, view: 800 };

describe("whether a reader left the end of a list", () => {
    it("measures what is still below the view", () => {
        expect(belowView(end)).toBe(0);
        expect(belowView({ ...end, top: 3000 })).toBe(200);
    });

    it("is no while they are at it, or within the slack", () => {
        expect(leftTheEnd(end, { ...end, top: 3150 }, SLACK, true)).toBe(false);
    });

    it("is yes when they go up a list that did not change size, however they did it", () => {
        expect(leftTheEnd(end, { ...end, top: 3000 }, SLACK, false)).toBe(true);
    });

    it("is no when content arrived under them and they did not move", () => {
        expect(leftTheEnd(end, { ...end, height: 6000 }, SLACK, false)).toBe(false);
        expect(leftTheEnd(end, { ...end, height: 6000 }, SLACK, true)).toBe(false);
    });

    it("is no when the box shrank over the newest lines", () => {
        expect(leftTheEnd(end, { ...end, view: 400 }, SLACK, false)).toBe(false);
    });

    it("is no when the browser moved them in a list that changed size, and yes when their hand did", () => {
        const moved = { top: 1200, height: 4100, view: 800 };
        expect(leftTheEnd(end, moved, SLACK, false)).toBe(false);
        expect(leftTheEnd(end, moved, SLACK, true)).toBe(true);
    });
});
