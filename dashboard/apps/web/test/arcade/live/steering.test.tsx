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

    it("stops the creature once every key is let go", () => {
        const sent: LiveInput[] = [];
        render(<Steering send={(_, input) => sent.push(input)} />);
        fireEvent.keyDown(document.body, { key: "d" });
        fireEvent.keyUp(document.body, { key: "d" });
        expect(sent.at(-1)).toEqual({ x: 0, y: 0 });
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
    const frame = (tick: number, x: number, full = false): ArenaFrame =>
        ({
            tick,
            ...(full ? { full: true } : {}),
            me: 7,
            size: 4000,
            cam: [x, 500, 400],
            add: [[1, x, 500, 30, 2, 7]],
            gone: [],
            who: [],
            mass: 50
        }) as unknown as ArenaFrame;
    /** Where the creature is drawn: the first arc is its body. */
    const drawn = (scene: ReturnType<typeof newScene>, now: number) => {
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
        drawArena(context, scene, 800, 800, now, { x: 0, y: 0 }, false);
        return arcs[0]!;
    };

    it("moves a creature between frames, never leaping to the newest", () => {
        const scene = newScene();
        takeFrame(scene, frame(0, 500, true), 1000);
        takeFrame(scene, frame(1, 700), 1000 + TICK_MS);
        const halfway = drawn(scene, 1000 + TICK_MS * 1.6);
        expect(halfway).toBeGreaterThan(500);
        expect(halfway).toBeLessThan(700);
    });

    it("catches up at once when frames start again after a pause", () => {
        const scene = newScene();
        takeFrame(scene, frame(0, 0, true), 0);
        for (let tick = 1; tick <= 10; tick++) takeFrame(scene, frame(tick, tick * 10), tick * TICK_MS);
        // The game was paused for five seconds, then goes on from the next tick
        const back = 10 * TICK_MS + 5000;
        for (let tick = 11; tick <= 14; tick++) takeFrame(scene, frame(tick, tick * 10), back + (tick - 11) * TICK_MS);
        const shown = drawn(scene, back + 3 * TICK_MS + 10);
        // Drawn near the newest frame, moving, not stuck on the last one or far behind it
        expect(shown).toBeGreaterThan(110);
        expect(shown).toBeLessThanOrEqual(150);
        expect(drawn(scene, back + 3 * TICK_MS + 30)).toBeGreaterThan(shown);
    });

    it("keeps one speed when frames arrive two at a time", () => {
        const scene = newScene();
        takeFrame(scene, frame(0, 0, true), 0);
        const places: number[] = [];
        // Ten units a tick, delivered in pairs every other tick
        for (let tick = 1; tick <= 40; tick++) {
            const arrives = (tick + (tick % 2)) * TICK_MS;
            takeFrame(scene, frame(tick, tick * 10), arrives);
            if (tick % 2 === 0)
                for (let part = 0; part < 4; part++)
                    places.push(drawn(scene, arrives + (part * TICK_MS) / 2));
        }
        const steps = places.slice(8).map((place, index, all) => (index ? place - all[index - 1]! : 5));
        for (const each of steps.slice(1)) {
            expect(each).toBeGreaterThan(4);
            expect(each).toBeLessThan(6);
        }
    });
});
