import { describe, expect, it } from "vitest";
import { movedInOrder } from "@/lib/polar/workbench/projects";

describe("sessions placed by hand", () => {
    it("moves one a step and keeps what the others were given", () => {
        expect(movedInOrder(["z", "a"], ["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b", "z"]);
    });

    it("says nothing moved past either end", () => {
        expect(movedInOrder([], ["a", "b"], "a", -1)).toBeNull();
        expect(movedInOrder([], ["a", "b"], "b", 1)).toBeNull();
        expect(movedInOrder([], ["a"], "missing", 1)).toBeNull();
    });
});
