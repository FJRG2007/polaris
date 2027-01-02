import { describe, expect, it } from "vitest";
import * as choices from "@/lib/polar/browser-choices";
import { inputToCdp } from "@/lib/agents/session-browser-protocol";

const options = [
    { label: "Apple", disabled: false },
    { label: "Banana", disabled: true },
    { label: "Blueberry", disabled: false },
    { label: "Apricot", disabled: false }
];

describe("the drawn list of a page's select", () => {
    it("moves past what is disabled and stops at the ends", () => {
        expect(choices.movedAt(options, "ArrowDown", 0)).toBe(2);
        expect(choices.movedAt(options, "ArrowUp", 0)).toBe(0);
        expect(choices.movedAt(options, "End", 0)).toBe(3);
        expect(choices.movedAt(options, "F1", 2)).toBe(2);
    });
    it("finds by what was typed", () => {
        expect(choices.typedAt(options, "a", 0)).toBe(3);
        expect(choices.typedAt(options, "aa", 3)).toBe(0);
        expect(choices.typedAt(options, "bl", 0)).toBe(2);
        expect(choices.typedAt(options, "z", 1)).toBe(1);
    });
    it("stays inside the picture", () => {
        const page = { width: 1000, height: 500 };
        expect(choices.listPlace({ x: 100, y: 50, width: 100, height: 50 }, page)).toMatchObject({
            top: "20%",
            left: "10%"
        });
        expect(choices.listPlace({ x: 900, y: 400, width: 100, height: 50 }, page)).toMatchObject({
            bottom: "20%",
            right: 0
        });
    });
    it("reaches the container as its own command", () => {
        expect(inputToCdp({ kind: "choose", index: 2 })).toEqual([
            { method: "Polaris.choose", params: { index: 2 } }
        ]);
    });
});
