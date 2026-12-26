/**
 * Press and hold turned into camera commands: sent at once, repeated while
 * held, stopped on release or when the control is taken away.
 */

import { axesAt } from "@polaris-app/places/src/lib/ptz-vector";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPtzHold, KEEPALIVE_MS, TAP_MS } from "@polaris-app/places/src/lib/ptz-hold";

const left = { pan: -1, tilt: 0, zoom: 0 } as const;
const upLeft = { pan: -1, tilt: 1, zoom: 0 } as const;

let sent: string[] = [];
const sender = {
    move: (axes: { pan: number; tilt: number }, held: boolean) =>
        void sent.push(`move ${axes.pan},${axes.tilt} ${held ? "held" : "press"}`),
    stop: () => void sent.push("stop")
};

beforeEach(() => {
    sent = [];
    vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("a held arrow", () => {
    it("is sent at once and repeated until let go, then stopped at once", () => {
        const hold = createPtzHold(sender);
        hold.press(left);
        expect(sent).toEqual(["move -1,0 press"]);
        vi.advanceTimersByTime(KEEPALIVE_MS * 2);
        expect(sent.slice(1)).toEqual(["move -1,0 held", "move -1,0 held"]);
        hold.release();
        expect(sent.at(-1)).toBe("stop");
        vi.advanceTimersByTime(KEEPALIVE_MS * 3);
        expect(sent).toHaveLength(4);
    });

    it("changes direction without a stop in between", () => {
        const hold = createPtzHold(sender);
        hold.press(left);
        hold.press(left);
        hold.press(upLeft);
        expect(sent).toEqual(["move -1,0 press", "move -1,1 held"]);
    });

    it("lets a tap run for one step before stopping", () => {
        const hold = createPtzHold(sender);
        hold.press(left);
        hold.release();
        expect(sent).toEqual(["move -1,0 press"]);
        vi.advanceTimersByTime(TAP_MS);
        expect(sent).toEqual(["move -1,0 press", "stop"]);
    });

    it("stops at once when canceled, tap or not, and only once", () => {
        const hold = createPtzHold(sender);
        hold.press(left);
        hold.release();
        hold.cancel();
        expect(sent).toEqual(["move -1,0 press", "stop"]);
        hold.cancel();
        vi.advanceTimersByTime(KEEPALIVE_MS * 2);
        expect(sent).toHaveLength(2);
    });
});

describe("the joystick", () => {
    it("reads eight directions and never a zoom", () => {
        expect(axesAt(1, 0)).toEqual({ pan: 1, tilt: 0, zoom: 0 });
        expect(axesAt(-0.7, -0.7)).toEqual(upLeft);
        expect(axesAt(0, 0.8)).toEqual({ pan: 0, tilt: -1, zoom: 0 });
        expect(axesAt(0.05, 0.05)).toBeNull();
    });
});
