import { describe, expect, it } from "vitest";
import * as bench from "@/lib/polar/workbench/layout";

const chat = (id: string): bench.TabTarget => ({ kind: "chat", threadId: id });
const names = (layout: bench.WorkbenchLayout) =>
    layout.groups.map((group) =>
        group.tabs.map((tab) =>
            tab.target.kind === "chat" ? tab.target.threadId : tab.target.kind
        )
    );
const idOf = (layout: bench.WorkbenchLayout, thread: string) =>
    bench.findTarget(layout, chat(thread))!.tab.id;
const withTabs = (...ids: string[]) =>
    ids.reduce((layout, id) => bench.openTab(layout, chat(id)), bench.emptyLayout());

describe("opening and closing tabs", () => {
    it("opens beside the one on screen and shows what is already open", () => {
        let layout = withTabs("a", "b", "c");
        layout = bench.activate(layout, idOf(layout, "a"));
        layout = bench.openTab(layout, chat("d"));
        expect(names(layout)).toEqual([["a", "d", "b", "c"]]);
        const again = bench.openTab(layout, chat("b"));
        expect(names(again)).toEqual(names(layout));
        expect(again.groups[0]!.active).toBe(idOf(layout, "b"));
    });

    it("replaces a preview, and keeps it once it is opened for good", () => {
        let layout = bench.openTab(withTabs("a"), chat("p1"), { preview: true });
        layout = bench.openTab(layout, chat("p2"), { preview: true });
        expect(names(layout)).toEqual([["a", "p2"]]);
        layout = bench.openTab(layout, chat("p2"));
        layout = bench.openTab(layout, chat("p3"), { preview: true });
        expect(names(layout)).toEqual([["a", "p2", "p3"]]);
    });

    it("hands the screen to the neighbor, and reopens where it was", () => {
        let layout = withTabs("a", "b", "c");
        layout = bench.activate(layout, idOf(layout, "b"));
        layout = bench.closeTabs(layout, [idOf(layout, "b")]);
        expect(layout.groups[0]!.active).toBe(idOf(layout, "c"));
        layout = bench.reopenClosed(layout);
        expect(names(layout)).toEqual([["a", "b", "c"]]);
        expect(layout.closed).toHaveLength(0);
    });

    it("leaves pinned tabs out of closing many, first in the strip", () => {
        let layout = withTabs("a", "b", "c");
        layout = bench.editTab(layout, idOf(layout, "c"), { pinned: true });
        expect(names(layout)).toEqual([["c", "a", "b"]]);
        layout = bench.closeTabs(layout, bench.closeScope(layout, idOf(layout, "b"), "others"));
        expect(names(layout)).toEqual([["c", "b"]]);
        layout = bench.closeTabs(layout, bench.closeScope(layout, idOf(layout, "b"), "all"));
        expect(names(layout)).toEqual([["c"]]);
    });

    it("keeps one empty group when the last tab closes", () => {
        const one = withTabs("a");
        const none = bench.closeTabs(one, [idOf(one, "a")]);
        expect(none.groups).toEqual([{ id: one.focused, tabs: [], active: null }]);
        expect(names(bench.openTab(none, chat("z")))).toEqual([["z"]]);
    });
});

describe("splitting", () => {
    it("moves a tab to a side and joins the space when that side empties", () => {
        let layout = withTabs("a", "b");
        layout = bench.dropTab(layout, idOf(layout, "b"), layout.focused, "right");
        expect(names(layout)).toEqual([["a"], ["b"]]);
        expect(bench.placed(layout.root).groups.map((rect) => rect.left)).toEqual([0, 0.5]);
        layout = bench.dropTab(layout, idOf(layout, "a"), layout.focused, "center");
        expect(names(layout)).toEqual([["b", "a"]]);
        expect(layout.root.type).toBe("group");
    });

    it("does not split a group off its only tab", () => {
        const layout = withTabs("a");
        expect(bench.dropTab(layout, idOf(layout, "a"), layout.focused, "left")).toBe(layout);
    });

    it("nests, resizes within bounds and evens out", () => {
        let layout = withTabs("a", "b", "c");
        layout = bench.dropTab(layout, idOf(layout, "b"), layout.focused, "right");
        const beside = bench.findTarget(layout, chat("b"))!.group.id;
        layout = bench.dropTab(layout, idOf(layout, "c"), beside, "right");
        expect(names(layout)).toEqual([["a"], ["b"], ["c"]]);
        layout = bench.equalize(layout);
        for (const rect of bench.placed(layout.root).groups) expect(rect.width).toBeCloseTo(1 / 3);
        layout = bench.resizeSplit(layout, "", 0.01);
        expect(bench.placed(layout.root).groups[0]!.width).toBe(bench.MIN_RATIO);
        expect(names(bench.mergeGroup(layout, layout.focused))).toEqual([["a"], ["b", "c"]]);
    });

    it("reorders by the place the drop shows", () => {
        const layout = withTabs("a", "b", "c");
        const group = layout.focused;
        expect(names(bench.moveTab(layout, idOf(layout, "a"), group, 3))).toEqual([
            ["b", "c", "a"]
        ]);
        expect(names(bench.moveTab(layout, idOf(layout, "c"), group, 0))).toEqual([
            ["c", "a", "b"]
        ]);
        expect(names(bench.moveTab(layout, idOf(layout, "b"), group, 1))).toEqual([
            ["a", "b", "c"]
        ]);
    });

    it("reads the zones of a body", () => {
        const box = { left: 100, top: 100, width: 100, height: 100 };
        const at = (x: number, y: number) => bench.dropZone(box, { x: 100 + x, y: 100 + y });
        expect([at(50, 50), at(5, 5), at(95, 50), at(50, 5), at(50, 95)]).toEqual([
            "center",
            "left",
            "right",
            "up",
            "down"
        ]);
    });
});

describe("a stored layout", () => {
    it("survives being written down, and refuses what is not one", () => {
        let layout = withTabs("a", "b");
        layout = bench.dropTab(layout, idOf(layout, "b"), layout.focused, "down");
        expect(bench.parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
        expect(bench.parseLayout({ version: 1 })).toBeNull();
        expect(bench.parseLayout({ ...layout, root: { type: "group", group: "gone" } })).toBeNull();
    });

    it("mends ids that name nothing", () => {
        const layout = withTabs("a", "b");
        const mended = bench.parseLayout({
            ...layout,
            focused: "gone",
            recent: ["gone"],
            groups: [{ ...layout.groups[0]!, active: "gone" }]
        })!;
        expect(mended.focused).toBe(layout.focused);
        expect(mended.groups[0]!.active).toBe(idOf(layout, "b"));
        expect(mended.recent).toEqual([]);
    });

    it("holds after any run of changes", () => {
        let seed = 7;
        const random = (below: number) => (seed = (seed * 16807) % 2147483647) % below;
        let layout = withTabs("0");
        for (let step = 1; step < 3000; step += 1) {
            const tabs = layout.groups.flatMap((group) => group.tabs);
            const tab = tabs[random(Math.max(1, tabs.length))]?.id ?? "none";
            const group = layout.groups[random(layout.groups.length)]!.id;
            const zone = (["center", "left", "right", "up", "down"] as const)[random(5)]!;
            const acts = [
                () => bench.openTab(layout, chat(String(random(40))), { group }),
                () => bench.closeTabs(layout, [tab]),
                () => bench.dropTab(layout, tab, group, zone),
                () => bench.moveTab(layout, tab, group, random(6)),
                () => bench.reopenClosed(layout),
                () => bench.editTab(layout, tab, { pinned: random(2) === 0 }),
                () => bench.mergeGroup(layout, group),
                () => bench.closeTabs(layout, bench.closeScope(layout, tab, "others")),
                () => bench.cycleTab(layout, 1)
            ];
            layout = acts[random(acts.length)]!();
            const all = layout.groups.flatMap((entry) => entry.tabs.map((each) => each.id));
            expect(new Set(all).size).toBe(all.length);
            expect(bench.groupsOf(layout.root)).toEqual(layout.groups.map((entry) => entry.id));
            expect(layout.groups.some((entry) => entry.id === layout.focused)).toBe(true);
            for (const entry of layout.groups) {
                expect(entry.tabs.length > 0 || layout.groups.length === 1).toBe(true);
                const shown = entry.tabs.some((each) => each.id === entry.active);
                expect(entry.active === null ? entry.tabs.length === 0 : shown).toBe(true);
            }
        }
        expect(bench.parseLayout(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    });
});

describe("moving and picking tabs by position", () => {
    it("moves one place and stops at the ends", () => {
        const layout = withTabs("a", "b", "c");
        expect(names(bench.shiftTab(layout, idOf(layout, "c"), -1))).toEqual([["a", "c", "b"]]);
        expect(bench.shiftTab(layout, idOf(layout, "a"), -1)).toBe(layout);
        expect(bench.shiftTab(layout, idOf(layout, "c"), 1)).toBe(layout);
    });

    it("goes to a position, nine being the last", () => {
        const layout = withTabs("a", "b", "c");
        expect(bench.activateAt(layout, 1).groups[0]!.active).toBe(idOf(layout, "a"));
        expect(bench.activateAt(layout, 9).groups[0]!.active).toBe(idOf(layout, "c"));
        expect(bench.activateAt(layout, 5)).toBe(layout);
    });

    it("lists the tabs as they were last looked at", () => {
        let layout = withTabs("a", "b", "c");
        layout = bench.activate(layout, idOf(layout, "a"));
        expect(bench.switcherTabs(layout).map((tab) => tab.id)).toEqual(
            ["a", "c", "b"].map((id) => idOf(layout, id))
        );
    });
});

describe("a session dragged in from the list", () => {
    const target: bench.TabTarget = { kind: "session", sessionId: "dragged" };

    it("splits the edge it was let go on, and is never open twice", () => {
        const start = withTabs("a");
        const group = start.focused;
        const edge = { kind: "body", group, zone: "right" } as const;
        const split = bench.dropNew(start, target, "Fix it", edge);
        expect(split.groups).toHaveLength(2);
        const again = bench.dropNew(split, target, "Fix it", { kind: "strip", group, index: 0 });
        const tabs = again.groups.flatMap((entry) => entry.tabs);
        expect(tabs.filter((tab) => tab.target.kind === "session")).toHaveLength(1);
        expect(again.groups.find((entry) => entry.id === group)!.tabs[0]!.target).toEqual(target);
    });
});

describe("a new tab in a split", () => {
    const session: bench.TabTarget = { kind: "session", sessionId: "s1" };
    const split = () => {
        const layout = bench.openTab(bench.emptyLayout(), session);
        return bench.splitWith(layout, layout.focused, "right", {
            target: { kind: "new", mode: "chat" }
        });
    };

    it("borrows the task of the pane beside it, and none when alone", () => {
        const layout = split();
        expect(bench.borrowedSession(layout, layout.focused)).toBe("s1");
        const alone = bench.openTab(bench.emptyLayout(), session);
        expect(bench.borrowedSession(alone, alone.focused)).toBeNull();
    });

    it("becomes the view, and brings an open one over instead of a second", () => {
        const layout = split();
        const fresh = layout.groups.find((group) => group.id === layout.focused)!.active!;
        const view = { kind: "view", sessionId: "s1", view: "terminal" } as const;
        expect(names(bench.borrowInto(layout, fresh, view))).toEqual([["session"], ["view"]]);
        const first = layout.groups.find((group) => group.id !== layout.focused)!.id;
        const open = bench.openTab(layout, view, { group: first, background: true });
        const moved = bench.borrowInto(open, fresh, view);
        expect(names(moved)).toEqual([["session"], ["view"]]);
        expect(bench.findTarget(moved, view)!.group.id).toBe(layout.focused);
    });
});
