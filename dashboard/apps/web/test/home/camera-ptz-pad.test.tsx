// @vitest-environment jsdom

/**
 * The joystick's pointer events: what is sent to the camera, and that nothing
 * pressed on it reaches the picture underneath, which would zoom or drag it.
 */

import "@/components/app-host/client";
import { withMessages } from "../setup/i18n";
import { PtzPad } from "@polaris-app/places/src/screens/ptz-pad";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

let sent: Record<string, unknown>[] = [];

beforeEach(() => {
    sent = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init: RequestInit) => {
            sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
            return new Response(null, { status: 204 });
        })
    );
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const under = {
    onPointerDown: vi.fn(),
    onPointerMove: vi.fn(),
    onPointerUp: vi.fn(),
    onDoubleClick: vi.fn()
};

function mount() {
    const view = render(
        withMessages(
            <div {...under}>
                <PtzPad cameraId="cam-1" />
            </div>
        )
    );
    const stick = screen.getByRole("group");
    stick.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
    return { view, stick };
}

const at = (x: number, y: number) => ({
    pointerId: 1,
    pointerType: "touch",
    button: 0,
    clientX: x,
    clientY: y
});

describe("the joystick", () => {
    it("moves while dragged, never zooms, and keeps every event to itself", () => {
        const { stick } = mount();
        fireEvent.pointerDown(stick, at(95, 50));
        fireEvent.pointerMove(stick, at(85, 15));
        fireEvent.pointerMove(stick, at(50, 5));
        fireEvent.doubleClick(stick, at(50, 5));
        fireEvent.pointerCancel(stick, at(50, 5));
        expect(sent.map((c) => [c.action, c.pan, c.tilt, c.zoom])).toEqual([
            ["move", 1, 0, 0],
            ["move", 1, 1, 0],
            ["move", 0, 1, 0],
            ["stop", undefined, undefined, undefined]
        ]);
        expect(sent.map((c) => c.seq)).toEqual([1, 2, 3, 4]);
        for (const handler of Object.values(under)) expect(handler).not.toHaveBeenCalled();
    });

    it("stops when the window loses focus and when the pad goes away", () => {
        const { view, stick } = mount();
        fireEvent.pointerDown(stick, at(5, 50));
        fireEvent.blur(window);
        expect(sent.map((c) => c.action)).toEqual(["move", "stop"]);
        fireEvent.pointerDown(stick, at(5, 50));
        view.unmount();
        expect(sent.map((c) => c.action)).toEqual(["move", "stop", "move", "stop"]);
    });

    it("takes arrow keys held together as a diagonal", () => {
        const { stick } = mount();
        fireEvent.keyDown(stick, { key: "ArrowUp" });
        fireEvent.keyDown(stick, { key: "ArrowLeft" });
        expect(sent.at(-1)).toMatchObject({ action: "move", pan: -1, tilt: 1 });
    });
});
