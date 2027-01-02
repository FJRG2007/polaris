// @vitest-environment jsdom
/** A captured mouse that no longer turns the view is given back. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { CameraSystem } from "../../../arcade/engine/shooter/camera/cameras.js";

afterEach(() => {
    Reflect.deleteProperty(document, "pointerLockElement");
    Reflect.deleteProperty(document, "exitPointerLock");
});

function locked(holder?: Element) {
    const canvas = document.createElement("canvas");
    const cameras = new CameraSystem(canvas, {
        getActiveEntity: () => ({ type: "person", heading: 0, speed: 0 })
    });
    const exit = vi.fn();
    Object.defineProperty(document, "pointerLockElement", { configurable: true, get: () => holder ?? canvas });
    Object.defineProperty(document, "exitPointerLock", { configurable: true, value: exit });
    return { cameras, exit };
}

describe("the pointer lock", () => {
    it("is kept while the view follows it, and released once it may not be", () => {
        const { cameras, exit } = locked();
        cameras.watchPointer();
        expect(exit).not.toHaveBeenCalled();
        cameras.lockAllowed = () => false;
        cameras.watchPointer();
        expect(exit).toHaveBeenCalledOnce();
        expect(cameras.releasing).toBe(true);
        expect(document.body.classList.contains("cursor-hidden")).toBe(false);
    });

    it("is released when something else holds it", () => {
        const { cameras, exit } = locked(document.createElement("div"));
        cameras.watchPointer();
        expect(exit).toHaveBeenCalledOnce();
    });
});
