import { describe, expect, it } from "vitest";
import {
    leavesEnd,
    showCommand,
    startShow,
    stepShow,
    type ShowState
} from "@/app/(app)/drive/viewer/pptx-show-state";

const kind = (key: string, shiftKey = false) => showCommand({ key, shiftKey })?.kind ?? null;

/** Presses keys in turn from slide `from` of a deck of 12. */
function press(keys: string[], from = 0): ShowState | "exit" {
    let state: ShowState | "exit" = startShow(from, 12);
    for (const key of keys) {
        if (state === "exit") break;
        state = stepShow(state, showCommand({ key })!, 12);
    }
    return state;
}

describe("the keys of a presented .pptx", () => {
    it("answers what keyboards and presenter remotes send", () => {
        for (const key of ["ArrowRight", "ArrowDown", "PageDown", " ", "n"])
            expect(kind(key)).toBe("next");
        for (const key of ["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"])
            expect(kind(key)).toBe("previous");
        expect(kind(" ", true)).toBe("previous");
        expect(kind("Enter")).toBe("enter");
        expect(kind("Home")).toBe("first");
        expect(kind("End")).toBe("last");
        for (const key of ["b", "B", "."]) expect(kind(key)).toBe("black");
        for (const key of ["w", "W", ","]) expect(kind(key)).toBe("white");
        expect(kind("l")).toBe("laser");
        // Swallowed, so a remote's start button does not reload the page.
        expect(kind("F5")).toBe("none");
        expect(kind("Tab")).toBeNull();
        expect(showCommand({ key: "l", ctrlKey: true })).toBeNull();
    });
});

describe("the end screen", () => {
    const leaves = (event: { key: string; ctrlKey?: boolean }) =>
        leavesEnd(event, showCommand(event));

    it("is left by any key but a way back, a bare modifier or one the dialog answers", () => {
        for (const key of ["a", "q", "PageDown", "Enter", "End", "5"])
            expect(leaves({ key })).toBe(true);
        for (const key of ["PageUp", "ArrowLeft", "Home", "F5", "Shift", "Tab", "Escape"])
            expect(leaves({ key })).toBe(false);
        expect(leaves({ key: "Control", ctrlKey: true })).toBe(false);
    });
});

describe("where a presented .pptx is", () => {
    it("starts inside the deck and stops at both ends before leaving", () => {
        expect(startShow(99, 12).index).toBe(11);
        expect(press(["PageUp"])).toMatchObject({ index: 0 });
        expect(press(["End", "PageDown"])).toMatchObject({ index: 12 });
        expect(press(["End", "PageDown", "PageDown"])).toBe("exit");
    });

    it("jumps to a typed number on Enter, held inside the deck", () => {
        expect(press(["1", "0", "Enter"])).toMatchObject({ index: 9, typed: "" });
        expect(press(["9", "9", "Enter"])).toMatchObject({ index: 11 });
        expect(press(["0", "Enter"], 4)).toMatchObject({ index: 0 });
        expect(press(["Enter"])).toMatchObject({ index: 1 });
        // Another key in between forgets the number.
        expect(press(["7", "ArrowRight", "Enter"])).toMatchObject({ index: 2 });
    });

    it("blanks the screen and comes back to the same slide", () => {
        expect(press(["b"], 3)).toMatchObject({ blank: "black", index: 3 });
        expect(press(["b", "b"], 3)).toMatchObject({ blank: null });
        expect(press(["b", "w"], 3)).toMatchObject({ blank: "white" });
        expect(press([".", "PageDown"], 3)).toMatchObject({ blank: null, index: 3 });
    });

    it("turns the laser on and off without moving", () => {
        expect(press(["l"], 2)).toMatchObject({ laser: true, index: 2 });
        expect(press(["l", "l"], 2)).toMatchObject({ laser: false });
    });
});
