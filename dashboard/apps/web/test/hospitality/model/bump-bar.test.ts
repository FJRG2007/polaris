/**
 * The bump bar: a keypad is a keyboard, so what it sends maps to a few actions
 * and never takes a key typed in a field, held with a modifier or pressed over
 * a dialog. The key map is read safely, a key serves one action, and moving the
 * selection stays on the list.
 */

import { describe, expect, it } from "vitest";
import {
    assignKey,
    assignable,
    BUMP_ACTIONS,
    DEFAULT_KEY_MAP,
    moveSelection,
    pressed,
    readKeyMap,
    resetAction,
    selectionAfter,
    type KeyTarget
} from "@polaris-app/hospitality/src/model/bump-bar";

const body: KeyTarget = { tag: "body", editable: false };
const press = (key: string, extra: object = {}, target: KeyTarget | null = body, dialog = false) =>
    pressed(DEFAULT_KEY_MAP, { key, ...extra }, target, dialog);

describe("pressed", () => {
    it("maps the factory keys of a bump bar to its functions", () => {
        expect(press("ArrowRight")).toEqual({ type: "next" });
        expect(press("ArrowLeft")).toEqual({ type: "previous" });
        expect(press("Enter")).toEqual({ type: "bump" });
        expect(press("Backspace")).toEqual({ type: "undo" });
        expect(press("PageDown")).toEqual({ type: "scrollDown" });
        expect(press("PageUp")).toEqual({ type: "scrollUp" });
    });

    it("selects a ticket from the number buttons: 1 to 9, then 0 for the tenth", () => {
        expect(press("1")).toEqual({ type: "pick", index: 0 });
        expect(press("9")).toEqual({ type: "pick", index: 8 });
        expect(press("0")).toEqual({ type: "pick", index: 9 });
    });

    it("never takes a key typed in a field", () => {
        for (const target of [
            { tag: "input", editable: false },
            { tag: "textarea", editable: false },
            { tag: "select", editable: false },
            { tag: "div", editable: true },
            { tag: "div", editable: false, role: "textbox" },
            { tag: "div", editable: false, role: "combobox" }
        ]) {
            for (const key of ["Enter", "Backspace", "ArrowRight", "1", "PageDown"])
                expect(press(key, {}, target), `${target.tag} ${key}`).toBeNull();
        }
    });

    it("never takes a key held with a modifier, or pressed over a dialog", () => {
        expect(press("Enter", { ctrlKey: true })).toBeNull();
        expect(press("ArrowRight", { altKey: true })).toBeNull();
        expect(press("1", { metaKey: true })).toBeNull();
        expect(press("Enter", {}, body, true)).toBeNull();
        expect(press("1", {}, body, true)).toBeNull();
    });

    it("lets a held key move and scroll but not bump or recall again", () => {
        expect(press("ArrowRight", { repeat: true })).toEqual({ type: "next" });
        expect(press("PageDown", { repeat: true })).toEqual({ type: "scrollDown" });
        expect(press("Enter", { repeat: true })).toBeNull();
        expect(press("Backspace", { repeat: true })).toBeNull();
        expect(press("1", { repeat: true })).toBeNull();
    });

    it("leaves Enter to a focused button instead of bumping twice", () => {
        expect(press("Enter", {}, { tag: "button", editable: false })).toBeNull();
        expect(press("Enter", {}, { tag: "div", editable: false, role: "button" })).toBeNull();
        expect(press("ArrowRight", {}, { tag: "button", editable: false })).toEqual({
            type: "next"
        });
    });

    it("ignores keys that are not the bar's", () => {
        expect(press("a")).toBeNull();
        expect(press("F2")).toBeNull();
    });

    it("follows a changed map, and a digit given to an action is that action's", () => {
        const map = readKeyMap({ bump: ["b", "3"], next: ["n"] });
        expect(pressed(map, { key: "b" }, body, false)).toEqual({ type: "bump" });
        expect(pressed(map, { key: "3" }, body, false)).toEqual({ type: "bump" });
        expect(pressed(map, { key: "n" }, body, false)).toEqual({ type: "next" });
        expect(pressed(map, { key: "ArrowRight" }, body, false)).toBeNull();
    });
});

describe("key map", () => {
    it("reads nothing, or garbage, as the defaults", () => {
        expect(readKeyMap(null)).toEqual(DEFAULT_KEY_MAP);
        expect(readKeyMap("x")).toEqual(DEFAULT_KEY_MAP);
        expect(readKeyMap({ bump: 5, undo: [1, null] })).toEqual(DEFAULT_KEY_MAP);
    });

    it("drops reserved keys, and gives a key to the first action that claims it", () => {
        expect(assignable("Tab")).toBe(false);
        expect(assignable("Escape")).toBe(false);
        expect(assignable("")).toBe(false);
        expect(assignable("z")).toBe(true);
        const map = readKeyMap({ next: ["x", "Tab"], previous: ["x", "y"] });
        expect(map.next).toEqual(["x"]);
        expect(map.previous).toEqual(["y"]);
    });

    it("property: every action keeps at least one key and no key serves two", () => {
        const keys = [
            "a",
            "b",
            "Enter",
            "ArrowLeft",
            "ArrowRight",
            "Tab",
            "1",
            " ",
            "PageUp",
            "Backspace"
        ];
        let state = 7;
        const next = () =>
            (state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296) / 4_294_967_296;
        for (let n = 0; n < 300; n++) {
            const raw = Object.fromEntries(
                BUMP_ACTIONS.map((a) => [
                    a,
                    Array.from(
                        { length: Math.floor(next() * 4) },
                        () => keys[Math.floor(next() * keys.length)]!
                    )
                ])
            );
            let map = readKeyMap(raw);
            for (let step = 0; step < 4; step++)
                map =
                    next() < 0.5
                        ? assignKey(
                              map,
                              BUMP_ACTIONS[Math.floor(next() * 6)]!,
                              keys[Math.floor(next() * keys.length)]!
                          )
                        : resetAction(map, BUMP_ACTIONS[Math.floor(next() * 6)]!);
            const all = BUMP_ACTIONS.flatMap((a) => map[a]);
            expect(new Set(all).size, JSON.stringify(map)).toBe(all.length);
            for (const a of BUMP_ACTIONS) expect(map[a].length, `${n} ${a}`).toBeGreaterThan(0);
        }
    });

    it("moves a key from the action that held it to the one it is given to, and resets one action", () => {
        const map = assignKey(DEFAULT_KEY_MAP, "bump", "ArrowRight");
        expect(map.bump).toContain("ArrowRight");
        expect(map.next).not.toContain("ArrowRight");
        expect(map.next.length).toBeGreaterThan(0);
        expect(resetAction(map, "next").next).toEqual(["ArrowRight"]);
    });
});

describe("selection", () => {
    const ids = ["a", "b", "c"];

    it("moves along the list and stops at its ends", () => {
        expect(moveSelection(ids, "a", 1)).toBe("b");
        expect(moveSelection(ids, "c", 1)).toBe("c");
        expect(moveSelection(ids, "a", -1)).toBe("a");
    });

    it("starts at the first when nothing, or a ticket that left, is selected", () => {
        expect(moveSelection(ids, null, 1)).toBe("a");
        expect(moveSelection(ids, "gone", 1)).toBe("a");
        expect(moveSelection(ids, null, -1)).toBe("c");
        expect(moveSelection([], null, 1)).toBeNull();
    });

    it("lands on the ticket that takes a bumped one's place, else the one before", () => {
        expect(selectionAfter(ids, "a")).toBe("b");
        expect(selectionAfter(ids, "c")).toBe("b");
        expect(selectionAfter(["a"], "a")).toBeNull();
        expect(selectionAfter(ids, "x")).toBeNull();
    });
});
