// @vitest-environment jsdom
/**
 * The PC controls: the mouse is taken by the press that starts play and only a captured mouse looks by moving, the cursor is hidden
 * only while captured, keys can be rebound, held actions can be switches, and an empty gun loads itself.
 */

import "../../../arcade/game/new-york/engine/setup.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CameraSystem } from "../../../arcade/engine/shooter/camera/cameras.js";
import { bindings, canonical, nextState } from "../../../arcade/engine/shooter/input/keybindings.js";
import { createWeaponState, finishReload, isReloading, pullTrigger } from "../../../arcade/engine/shooter/combat/weapons.js";
import { NEW_YORK_THEME } from "../../../arcade/game/new-york/engine/theme.js";

const WEAPONS = NEW_YORK_THEME.weapons;

vi.mock("../../../arcade/game/new-york/engine/landmarks.js", () => ({ bryantParkLawn: () => 0 }));

function build() {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => null });
    canvas.requestPointerLock = vi.fn(async () => {});
    // jsdom has no pointer capture
    Object.assign(canvas, { setPointerCapture: vi.fn(), hasPointerCapture: vi.fn(() => false), releasePointerCapture: vi.fn() });
    window.matchMedia = vi.fn(() => ({ matches: true })) as never;
    const cameras = new CameraSystem(canvas, { getActiveEntity: () => ({ type: "person", heading: 0 }) });
    return { cameras, canvas };
}

function capture(canvas: HTMLCanvasElement) {
    Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => canvas });
}

function move(target: EventTarget) {
    const event = new MouseEvent("mousemove", { bubbles: true });
    Object.defineProperties(event, { movementX: { value: 40 }, movementY: { value: 0 } });
    target.dispatchEvent(event);
}

afterEach(() => {
    bindings.reset();
    document.body.innerHTML = "";
    document.body.className = "";
});

describe("mouse", () => {
    it("asks for the raw mouse when play starts, not while a menu holds the game", () => {
        const { cameras, canvas } = build();
        cameras.lockAllowed = () => false;
        cameras.requestLock();
        expect(canvas.requestPointerLock).not.toHaveBeenCalled();
        cameras.lockAllowed = () => true;
        cameras.requestLock();
        expect(canvas.requestPointerLock).toHaveBeenCalledWith({ unadjustedMovement: true });
    });

    it("looks by moving only once the mouse is captured, so a free cursor never turns the view", () => {
        const { cameras, canvas } = build();
        move(canvas);
        expect(cameras.personLook.yaw).toBe(0);
        capture(canvas);
        move(canvas);
        expect(cameras.personLook.yaw).not.toBe(0);
    });

    it("asks for the ordinary lock when the raw one is turned down, and lets clicks shoot when neither comes", async () => {
        const { cameras, canvas } = build();
        canvas.requestPointerLock = vi.fn(async () => {
            throw new DOMException("no", "SecurityError");
        });
        cameras.requestLock(true);
        await new Promise((done) => setTimeout(done));
        expect(canvas.requestPointerLock).toHaveBeenCalledTimes(2);
        expect(cameras.lockRefused).toBe(true);
    });

    it("lets clicks shoot in a browser that has no pointer lock at all", () => {
        const { cameras, canvas } = build();
        canvas.requestPointerLock = undefined as never;
        cameras.requestLock(true);
        expect(cameras.lockRefused).toBe(true);
    });

    it("keeps a refused click's mousedown, which is the shot", () => {
        const { cameras, canvas } = build();
        const press = () => {
            const event = Object.assign(new MouseEvent("pointerdown", { button: 0, cancelable: true }), { pointerType: "mouse", pointerId: 1 });
            canvas.dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect(press()).toBe(true);
        cameras.lockRefused = true;
        canvas.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1 }));
        expect(press()).toBe(false);
    });

    it("takes a mouse click as proof of a mouse, and a click on a readout beside the canvas too", () => {
        const { cameras, canvas } = build();
        window.matchMedia = vi.fn(() => ({ matches: false })) as never;
        cameras.requestLock();
        expect(canvas.requestPointerLock).not.toHaveBeenCalled();
        const readout = document.body.appendChild(document.createElement("div"));
        readout.dispatchEvent(Object.assign(new MouseEvent("pointerdown", { bubbles: true, button: 0 }), { pointerType: "mouse" }));
        expect(canvas.requestPointerLock).toHaveBeenCalled();
    });

    it("hides a captured cursor and shows a free one, and any over menus, the map and the start screen", () => {
        const { cameras, canvas } = build();
        cameras.syncCursor();
        expect(document.body.classList.contains("cursor-hidden")).toBe(false);
        capture(canvas);
        for (const [allowed, hidden] of [[true, true], [false, false]]) {
            cameras.lockAllowed = () => allowed;
            cameras.syncCursor();
            expect(document.body.classList.contains("cursor-hidden")).toBe(hidden);
        }
    });
});

describe("bindings", () => {
    it("moves an action to another key, swapping with whoever had it", () => {
        expect(bindings.bind("reload", "KeyT")).toEqual({ ok: true, swapped: null });
        expect(canonical("KeyT")).toBe("KeyR");
        expect(canonical("KeyR")).toBeNull();
        expect(bindings.bind("jump", "KeyT")).toEqual({ ok: true, swapped: "reload" });
        expect(canonical("KeyT")).toBe("Space");
        expect(canonical("Space")).toBe("KeyR");
        expect(bindings.bind("forward", "Mouse0").ok).toBe(false);
    });

    it("is kept, and junk in the storage is ignored", () => {
        bindings.bind("reload", "KeyT");
        bindings.setMode("aim", "toggle");
        bindings.load();
        expect([bindings.keys.reload, bindings.modes.aim]).toEqual(["KeyT", "toggle"]);
        localStorage.setItem("nyc-controls", "{\"keys\":{\"reload\":\"<x>\"},\"modes\":{\"aim\":5}}");
        bindings.load();
        expect([bindings.keys.reload, bindings.modes.aim]).toEqual(["KeyR", "hold"]);
    });

    it("holds or switches", () => {
        expect(nextState("hold", false, true)).toBe(true);
        expect(nextState("hold", true, false)).toBe(false);
        expect(nextState("toggle", false, true)).toBe(true);
        expect(nextState("toggle", true, false)).toBe(true);
        expect(nextState("toggle", true, true, true)).toBe(true);
        expect(nextState("toggle", true, true)).toBe(false);
    });
});

describe("reload", () => {
    it("starts by itself once the magazine is empty", () => {
        const state = createWeaponState(WEAPONS.pistol, { magazine: 1, reserve: 5 });
        expect(pullTrigger(state, 1, { down: true })?.empty).toBe(false);
        expect(isReloading(state, 1.5)).toBe(true);
        finishReload(state, 10);
        expect([state.magazine, state.reserve]).toEqual([5, 0]);
    });

    it("starts again after it was given up, and clicks once when there is nothing left", () => {
        const state = createWeaponState(WEAPONS.pistol, { magazine: 0, reserve: 3 });
        pullTrigger(state, 1, { down: false });
        expect(isReloading(state, 1)).toBe(true);
        const dry = createWeaponState(WEAPONS.pistol, { magazine: 0, reserve: 0 });
        expect(pullTrigger(dry, 1, { down: true })?.empty).toBe(true);
        expect(pullTrigger(dry, 1.1, { down: true })).toBeNull();
    });
});
