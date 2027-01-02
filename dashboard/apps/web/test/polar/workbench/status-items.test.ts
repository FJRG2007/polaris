import { describe, expect, it } from "vitest";
import { parseHidden, toggleHidden } from "@/lib/polar/workbench/status-items";

describe("what the status bar shows", () => {
    it("shows everything when nothing was kept, and drops names it does not know", () => {
        expect(parseHidden(null)).toEqual([]);
        expect(parseHidden("ports,nonsense,usage")).toEqual(["usage", "ports"]);
    });

    it("takes one off and puts it back", () => {
        const without = toggleHidden([], "ports");
        expect(without).toEqual(["ports"]);
        expect(toggleHidden(without, "ports")).toEqual([]);
    });
});
