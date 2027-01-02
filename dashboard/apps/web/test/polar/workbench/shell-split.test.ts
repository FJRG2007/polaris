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

describe("named and expanded panes", () => {
    const split = shells.splitShellTab(shells.NO_SHELL_TABS, true);

    it("keeps a name until it is emptied", () => {
        const named = shells.renameShellTab(split, 1, "  server  ");
        expect(named.names?.[1]).toBe("server");
        expect(shells.renameShellTab(named, 1, " ").names?.[1]).toBeUndefined();
        expect(shells.renameShellTab(split, 9, "x")).toBe(split);
    });

    it("keeps the names and the split when another shell is opened", () => {
        const more = shells.openShellTab(shells.expandPane(shells.renameShellTab(split, 1, "server"), "agent"));
        expect(more).toMatchObject({ names: { 1: "server" }, active: 2, beside: 1 });
        expect(shells.shellPanes(more)).toEqual([2, 1]);
    });

    it("shows one pane while it is expanded", () => {
        expect(shells.shellPanes(split)).toEqual(["agent", 1]);
        const wide = shells.expandPane(split, 1);
        expect(shells.shellPanes(wide)).toEqual([1]);
        expect(shells.shellPanes(shells.expandPane(wide, 1))).toEqual(["agent", 1]);
        expect(shells.shellPanes(shells.closeShellTab(wide, 1))).toEqual(["agent"]);
    });
});
