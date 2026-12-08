/**
 * Pins how touch on the session screen turns into mouse actions: taps, long
 * presses, drags and two-finger scrolls in direct mode, the cursor and
 * tap-then-drag in trackpad mode, and pinch zoom staying inside the stage.
 */
import { describe, expect, it } from "vitest";
import * as touch from "@polaris-app/remote-desktops/src/screens/touch-gestures";

const size = { width: 400, height: 300 };
const kinds = (out: readonly touch.GestureOutput[]) => out.map((item) => ("button" in item ? `${item.kind}${item.button}` : item.kind));

describe("direct touch", () => {
    const start = touch.initialGesture("direct", size);

    it("clicks where a tap lands", () => {
        const down = touch.touchStart(start, [{ x: 50, y: 60 }], 0);
        const up = touch.touchEnd(down.state, [], 100);
        expect(up.out).toEqual([
            { kind: "move", at: { x: 50, y: 60 } },
            { kind: "down", at: { x: 50, y: 60 }, button: 0 },
            { kind: "up", at: { x: 50, y: 60 }, button: 0 }
        ]);
        expect(up.state.phase.kind).toBe("idle");
    });

    it("treats a small wobble as a tap", () => {
        let step = touch.touchStart(start, [{ x: 50, y: 60 }], 0);
        step = touch.touchMove(step.state, [{ x: 55, y: 64 }]);
        expect(step.out).toEqual([]);
        step = touch.touchEnd(step.state, [], 80);
        expect(kinds(step.out)).toEqual(["move", "down0", "up0"]);
        expect(step.out[0]).toEqual({ kind: "move", at: { x: 50, y: 60 } });
    });

    it("right clicks on a long press, and nothing more on release", () => {
        let step = touch.touchStart(start, [{ x: 20, y: 30 }], 0);
        expect(touch.touchHeld(step.state, touch.LONG_PRESS_MS - 1).out).toEqual([]);
        step = touch.touchHeld(step.state, touch.LONG_PRESS_MS);
        expect(kinds(step.out)).toEqual(["move", "down2", "up2"]);
        step = touch.touchEnd(step.state, [], 900);
        expect(step.out).toEqual([]);
        expect(step.state.phase.kind).toBe("idle");
    });

    it("does not right click a finger that moved away", () => {
        let step = touch.touchStart(start, [{ x: 20, y: 30 }], 0);
        step = touch.touchMove(step.state, [{ x: 80, y: 30 }]);
        expect(touch.touchHeld(step.state, 800).out).toEqual([]);
    });

    it("drags with the left button held from where the finger started", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchMove(step.state, [{ x: 40, y: 10 }]);
        expect(step.out).toEqual([
            { kind: "move", at: { x: 10, y: 10 } },
            { kind: "down", at: { x: 10, y: 10 }, button: 0 },
            { kind: "move", at: { x: 40, y: 10 } }
        ]);
        step = touch.touchMove(step.state, [{ x: 60, y: 20 }]);
        expect(step.out).toEqual([{ kind: "move", at: { x: 60, y: 20 } }]);
        step = touch.touchEnd(step.state, [], 400);
        expect(step.out).toEqual([{ kind: "up", at: { x: 60, y: 20 }, button: 0 }]);
    });

    it("lets go of a drag the browser cancels", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchMove(step.state, [{ x: 40, y: 10 }]);
        step = touch.touchCancel(step.state);
        expect(kinds(step.out)).toEqual(["up0"]);
        expect(step.state.phase.kind).toBe("idle");
    });

    it("lets go of a drag a second finger interrupts", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchMove(step.state, [{ x: 40, y: 10 }]);
        step = touch.touchStart(step.state, [{ x: 40, y: 10 }, { x: 100, y: 10 }], 300);
        expect(kinds(step.out)).toEqual(["up0"]);
        expect(step.state.phase.kind).toBe("two");
    });
});

describe("two fingers", () => {
    const start = touch.initialGesture("direct", size);
    const pair = (y: number, gap = 40): touch.Point[] => [{ x: 100, y }, { x: 100 + gap, y }];

    it("scroll the content the way the fingers move", () => {
        let step = touch.touchStart(start, pair(200), 0);
        step = touch.touchMove(step.state, pair(170));
        expect(step.out).toEqual([{ kind: "wheel", at: { x: 120, y: 200 }, dx: 0, dy: 30 }]);
        step = touch.touchMove(step.state, pair(160));
        expect(step.out).toEqual([{ kind: "wheel", at: { x: 120, y: 200 }, dx: 0, dy: 10 }]);
    });

    it("right click on a quick tap", () => {
        let step = touch.touchStart(start, pair(100), 0);
        step = touch.touchEnd(step.state, [{ x: 100, y: 100 }], 120);
        expect(kinds(step.out)).toEqual(["move", "down2", "up2"]);
        expect(step.state.phase.kind).toBe("spent");
        step = touch.touchEnd(step.state, [], 150);
        expect(step.out).toEqual([]);
        expect(step.state.phase.kind).toBe("idle");
    });

    it("do nothing on a slow tap", () => {
        const step = touch.touchStart(start, pair(100), 0);
        expect(touch.touchEnd(step.state, [], 700).out).toEqual([]);
    });

    it("pinch to zoom around the point between them", () => {
        let step = touch.touchStart(start, pair(150), 0);
        step = touch.touchMove(step.state, [{ x: 80, y: 150 }, { x: 160, y: 150 }]);
        expect(step.out.at(-1)?.kind).toBe("view");
        expect(step.state.view.zoom).toBeCloseTo(2);
        expect(step.state.view.x).toBeCloseTo(-120);
        expect(step.state.view.y).toBeCloseTo(-150);
    });

    it("pan a zoomed desktop instead of scrolling it", () => {
        const zoomed = touch.withView(start, { zoom: 2, x: -100, y: -100 });
        let step = touch.touchStart(zoomed, pair(150), 0);
        step = touch.touchMove(step.state, pair(130));
        expect(step.out).toEqual([{ kind: "view", view: { zoom: 2, x: -100, y: -120 } }]);
    });

    it("stop at a third finger", () => {
        let step = touch.touchStart(start, pair(150), 0);
        step = touch.touchStart(step.state, [...pair(150), { x: 10, y: 10 }], 10);
        expect(step.state.phase.kind).toBe("spent");
        expect(touch.touchMove(step.state, pair(100)).out).toEqual([]);
    });
});

describe("trackpad touch", () => {
    const start = touch.initialGesture("trackpad", size);

    it("starts the cursor in the middle and moves it by the finger's travel", () => {
        expect(start.cursor).toEqual({ x: 200, y: 150 });
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchMove(step.state, [{ x: 30, y: 5 }]);
        expect(step.out).toEqual([
            { kind: "cursor", at: { x: 220, y: 145 } },
            { kind: "move", at: { x: 220, y: 145 } }
        ]);
    });

    it("keeps the cursor on the stage", () => {
        let step = touch.touchStart(start, [{ x: 0, y: 0 }], 0);
        step = touch.touchMove(step.state, [{ x: 900, y: -900 }]);
        expect(step.state.cursor).toEqual({ x: 400, y: 0 });
    });

    it("clicks where the cursor is, not where the finger is", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchEnd(step.state, [], 90);
        expect(step.out).toEqual([
            { kind: "move", at: { x: 200, y: 150 } },
            { kind: "down", at: { x: 200, y: 150 }, button: 0 },
            { kind: "up", at: { x: 200, y: 150 }, button: 0 }
        ]);
    });

    it("does not click after a finger only moved the cursor", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchMove(step.state, [{ x: 60, y: 10 }]);
        expect(touch.touchEnd(step.state, [], 200).out).toEqual([]);
    });

    it("holds the button on tap, then drag", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchEnd(step.state, [], 80);
        step = touch.touchStart(step.state, [{ x: 10, y: 10 }], 80 + touch.TAP_DRAG_MS);
        step = touch.touchMove(step.state, [{ x: 40, y: 10 }]);
        expect(step.out).toEqual([
            { kind: "down", at: { x: 200, y: 150 }, button: 0 },
            { kind: "cursor", at: { x: 230, y: 150 } },
            { kind: "move", at: { x: 230, y: 150 } }
        ]);
        step = touch.touchEnd(step.state, [], 700);
        expect(step.out).toEqual([{ kind: "up", at: { x: 230, y: 150 }, button: 0 }]);
    });

    it("does not drag when the second tap comes late", () => {
        let step = touch.touchStart(start, [{ x: 10, y: 10 }], 0);
        step = touch.touchEnd(step.state, [], 80);
        step = touch.touchStart(step.state, [{ x: 10, y: 10 }], 81 + touch.TAP_DRAG_MS);
        step = touch.touchMove(step.state, [{ x: 40, y: 10 }]);
        expect(kinds(step.out)).toEqual(["cursor", "move"]);
    });

    it("right clicks at the cursor on a long press", () => {
        const step = touch.touchHeld(touch.touchStart(start, [{ x: 10, y: 10 }], 0).state, touch.LONG_PRESS_MS);
        expect(step.out[1]).toEqual({ kind: "down", at: { x: 200, y: 150 }, button: 2 });
    });

    it("scrolls at the cursor", () => {
        let step = touch.touchStart(start, [{ x: 0, y: 100 }, { x: 40, y: 100 }], 0);
        step = touch.touchMove(step.state, [{ x: 0, y: 80 }, { x: 40, y: 80 }]);
        expect(step.out).toEqual([{ kind: "wheel", at: { x: 200, y: 150 }, dx: 0, dy: 20 }]);
    });
});

describe("view", () => {
    it("never zooms out past the fitted desktop or in past the limit", () => {
        expect(touch.clampView({ zoom: 0.2, x: 50, y: 50 }, size)).toEqual(touch.FITTED);
        expect(touch.clampView({ zoom: 9, x: 0, y: 0 }, size).zoom).toBe(touch.MAX_ZOOM);
        expect(touch.clampView({ zoom: Number.NaN, x: 0, y: 0 }, size)).toEqual(touch.FITTED);
    });

    it("keeps the desktop covering the stage", () => {
        expect(touch.clampView({ zoom: 2, x: -1000, y: 20 }, size)).toEqual({ zoom: 2, x: -400, y: 0 });
    });

    it("keeps the point under the fingers in place when zooming", () => {
        const view = touch.zoomAt(touch.FITTED, { x: 100, y: 100 }, 2, size);
        expect(touch.unzoom(view, { x: 100, y: 100 })).toEqual({ x: 100, y: 100 });
    });

    it("pulls the view and cursor back inside a smaller stage", () => {
        const state = touch.withView(touch.initialGesture("trackpad", size), { zoom: 2, x: -400, y: -300 });
        const turned = touch.resized(state, { width: 300, height: 200 });
        expect(turned.view).toEqual({ zoom: 2, x: -300, y: -200 });
        expect(turned.cursor).toEqual({ x: 200, y: 150 });
        expect(touch.resized(state, { width: 100, height: 100 }).cursor).toEqual({ x: 100, y: 100 });
    });

    it("drops a gesture in progress when the mode changes", () => {
        const step = touch.touchStart(touch.initialGesture("direct", size), [{ x: 1, y: 1 }], 0);
        const switched = touch.withMode(step.state, "trackpad");
        expect(switched.phase.kind).toBe("idle");
        expect(switched.mode).toBe("trackpad");
    });
});
