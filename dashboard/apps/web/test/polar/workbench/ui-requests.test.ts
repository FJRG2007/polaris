import { describe, expect, it } from "vitest";
import { ask, take } from "@/lib/polar/workbench/ui-requests";

describe("an ask the palette leaves for a control", () => {
    it("is taken once", () => {
        ask("a");
        expect(take("a")).toBe(true);
        expect(take("a")).toBe(false);
    });

    it("is forgotten after a moment", () => {
        ask("b");
        expect(take("b", Date.now() + 60_000)).toBe(false);
    });
});
