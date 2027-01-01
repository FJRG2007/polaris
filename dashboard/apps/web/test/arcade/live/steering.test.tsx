// @vitest-environment jsdom

/** The tide pool as it is steered and drawn: a pad that never centers, keys let go,
 *  a paused game on this device, and a drawing that never jumps. */

import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useControls } from "../../../../arcade/src/screens/live/controls";
import { localSession } from "../../../../arcade/src/screens/live/session";
import { parseLiveOptions } from "../../../../arcade/src/lib/live/options";
import type { ArenaFrame } from "../../../../arcade/src/lib/live/arena/view";
import { TICK_MS, type LiveInput } from "../../../../arcade/src/lib/live/types";
import { drawArena, newScene, takeFrame } from "../../../../arcade/src/screens/live/arena-draw";

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function Steering({ send }: { send: (player: number, input: LiveInput) => void }) {
    const surface = useRef<HTMLDivElement>(null);
    useControls({ kind: "tidepool", players: 1, surface, send, onMenu: () => {}, paused: false });
    return <div ref={surface} />;
}

/** One pad whose left stick reads `axes`. */
function pad(axes: number[]) {
    return {
        id: "Test pad (STANDARD GAMEPAD)",
        index: 0,
        connected: true,
        mapping: "standard",
        axes,
        buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false, touched: false })),
        timestamp: 0
    };
}

describe("steering", () => {
    it("takes no way from a pad until its stick has been seen at rest", () => {
        let axes = [-1, -1, 0, 0];
        vi.stubGlobal("navigator", { ...navigator, getGamepads: () => [pad(axes)] });
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
        vi.stubGlobal("cancelAnimationFrame", () => {});
        const sent: LiveInput[] = [];
        render(<Steering send={(_, input) => sent.push(input)} />);
        const poll = () => frames.splice(0).forEach((run) => run(0));
        poll();
        poll();
        expect(sent).toEqual([]);
        axes = [0, 0, 0, 0];
        poll();
        axes = [1, 0, 0, 0];
        poll();
        expect(sent).toEqual([{ x: 1, y: 0 }]);
    });

    it("keeps the other key's way when one of two is let go", () => {
        const sent: LiveInput[] = [];
        render(<Steering send={(_, input) => sent.push(input)} />);
        fireEvent.keyDown(document.body, { key: "ArrowUp" });
        fireEvent.keyDown(document.body, { key: "ArrowRight" });
        fireEvent.keyUp(document.body, { key: "ArrowUp" });
        expect(sent.at(-1)).toEqual({ x: 1, y: 0 });
    });
});

describe("a game on this device", () => {
    it("stands still while it is paused", () => {
        vi.useFakeTimers();
        const session = localSession("tidepool", parseLiveOptions("tidepool", {})!, ["Ana"]);
        const ticks: number[] = [];
        const stop = session.subscribe(
            (frame) => ticks.push((frame as ArenaFrame).tick),
            () => {}
        );
        vi.advanceTimersByTime(TICK_MS * 3);
        session.pause!(true);
        const held = ticks.at(-1);
        vi.advanceTimersByTime(TICK_MS * 10);
        expect(ticks.at(-1)).toBe(held);
        session.pause!(false);
        vi.advanceTimersByTime(TICK_MS * 2);
        expect(ticks.at(-1)).toBeGreaterThan(held!);
        stop();
    });
});

describe("the drawing", () => {
    it("eases a creature toward where it is, never leaping there", () => {
        const scene = newScene();
        const frame = (x: number, full = false): ArenaFrame =>
            ({
                tick: 0,
                ...(full ? { full: true } : {}),
                me: 7,
                size: 2000,
                cam: [x, 500, 400],
                add: [[1, x, 500, 30, 2, 7]],
                gone: [],
                who: [],
                mass: 50
            }) as unknown as ArenaFrame;
        takeFrame(scene, frame(500, true), 1000);
        const arcs: number[] = [];
        const context = new Proxy(
            {},
            {
                get: (_, name) =>
                    name === "arc"
                        ? (x: number) => arcs.push(x)
                        : name === "measureText"
                          ? () => ({ width: 0 })
                          : () => {},
                set: () => true
            }
        ) as unknown as CanvasRenderingContext2D;
        drawArena(context, scene, 800, 800, 1000, { x: 0, y: 0 }, false);
        // The server says it is 200 further on; one frame later it is on its way, not there
        takeFrame(scene, frame(700), 1010);
        arcs.length = 0;
        drawArena(context, scene, 800, 800, 1010 + TICK_MS, { x: 0, y: 0 }, false);
        const eye = arcs[0]!;
        expect(eye).toBeGreaterThan(500);
        expect(eye).toBeLessThan(700);
    });
});
