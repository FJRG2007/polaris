import { describe, expect, it } from "vitest";
import * as input from "../../../../arcade/src/lib/party/input";

const pad = (pressed: number[], axes = [0, 0]) => ({
    buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: pressed.includes(index) })),
    axes
});

describe("party input", () => {
    it("reads buttons and sticks as the same actions", () => {
        expect([...input.padActions(pad([0, 14]))]).toEqual(["confirm", "left"]);
        expect([...input.padActions(pad([], [0.9, -0.9]))]).toEqual(["right", "up"]);
        expect(input.padActions(pad([], [0.3, 0.3])).size).toBe(0);
    });

    it("takes a controller's own mapping", () => {
        const mapping = { ...input.DEFAULT_MAPPING, buttons: { 3: "confirm" as const } };
        expect([...input.padActions(pad([0, 3]), mapping)]).toEqual(["confirm"]);
    });

    it("moves to the nearest control that way, straight ahead first", () => {
        const boxes = [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 0, y: 100 },
            { x: 100, y: 100 }
        ];
        expect(input.nextBox(boxes, 0, "right")).toBe(1);
        expect(input.nextBox(boxes, 0, "down")).toBe(2);
        expect(input.nextBox(boxes, 3, "up")).toBe(1);
        expect(input.nextBox(boxes, 0, "left")).toBeNull();
    });
});
