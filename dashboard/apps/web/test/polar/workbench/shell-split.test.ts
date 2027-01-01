import { describe, expect, it } from "vitest";
import * as shells from "@/components/polar/shell-tabs";

describe("a split terminal", () => {
    const split = shells.splitShellTab(shells.NO_SHELL_TABS);

    it("keeps the tab on screen and puts a new shell beside it", () => {
        expect(split).toMatchObject({ shells: [1], active: "agent", beside: 1 });
    });

    it("never shows one shell twice", () => {
        expect(shells.showShellTab(split, 1)).toMatchObject({ active: 1, beside: null });
        const two = shells.showShellTab(shells.openShellTab(split), 2);
        expect(shells.closeShellTab(two, 2)).toMatchObject({ active: 1, beside: null });
        expect(shells.closeShellTab(split, 1)).toMatchObject({ beside: null });
    });
});
