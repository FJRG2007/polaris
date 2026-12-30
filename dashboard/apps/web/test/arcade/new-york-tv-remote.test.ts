/**
 * The TV's remote as a controller: what its keys become in the city and in a
 * menu, that Back is left to the TV app when there is nothing to do with it,
 * and what a television is given to draw.
 */

// @vitest-environment jsdom

import "../../../arcade/game/new-york/engine/setup.js";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error the game's engine is plain JavaScript
import { remoteFrame, TvRemote, withRemote } from "../../../arcade/engine/shooter/input/tv-remote.js";
// @ts-expect-error the game's engine is plain JavaScript
import { deviceQuality, renderScale } from "../../../arcade/game/new-york/engine/quality.js";

const key = (type: string, name: string) =>
    new KeyboardEvent(type, { key: name, cancelable: true, bubbles: true });

describe("the TV remote", () => {
    it("drives with the triggers at a wheel, walks on foot, and is a d-pad in a menu", () => {
        const up = new Set(["up"]);
        expect(remoteFrame(up, { mode: "car" }).buttons[7].pressed).toBe(true);
        expect(remoteFrame(up, { mode: "person" }).buttons[7].pressed).toBe(false);
        expect(remoteFrame(up, { mode: "person" }).axes[1]).toBe(-1);
        const menu = remoteFrame(up, { menu: true });
        expect(menu.buttons[12].pressed).toBe(true);
        expect(menu.axes).toEqual([0, 0, 0, 0]);
    });

    it("reads keys by name, and keeps a tap long enough for a slow frame", () => {
        const remote = new TvRemote({ enabled: true });
        remote.context = () => ({ menu: false, mode: "car" });
        const down = key("keydown", "Enter");
        window.dispatchEvent(down);
        window.dispatchEvent(key("keyup", "Enter"));
        expect(down.defaultPrevented).toBe(true);
        expect(remote.read(performance.now()).buttons[0].pressed).toBe(true);
        expect(remote.read(performance.now() + 1000).buttons[0].pressed).toBe(false);
        remote.context = null;
    });

    it("leaves Back to the TV app unless the game did something with it", () => {
        const handled = vi.fn(() => false);
        const remote = new TvRemote({ enabled: true, onSystemKey: handled });
        const back = key("keydown", "GoBack");
        window.dispatchEvent(back);
        expect(back.defaultPrevented).toBe(false);
        handled.mockReturnValue(true);
        const again = key("keydown", "GoBack");
        window.dispatchEvent(again);
        expect(again.defaultPrevented).toBe(true);
        remote.onSystemKey = null;
    });

    it("is nothing off a television", () => {
        const remote = new TvRemote({ enabled: false });
        remote.context = () => ({ menu: false, mode: "car" });
        expect(remote.read()).toBeNull();
    });

    it("lays its keys over the phone's pad", () => {
        const phone = {
            id: "Phone", index: -1, mapping: "standard", connected: true, timestamp: 1,
            axes: [0, 0, 0, 0],
            buttons: Array.from({ length: 17 }, () => ({ value: 0, pressed: false }))
        };
        const both = withRemote(phone, { ...remoteFrame(new Set(["left"]), { mode: "car" }), timestamp: 2 });
        expect(both.axes[0]).toBe(-1);
        expect(both.id).toBe("Phone");
    });
});

describe("a television's graphics", () => {
    it("starts low and draws no wider than it needs to", () => {
        const renderer = { backend: { isWebGPUBackend: true } };
        expect(deviceQuality(renderer, "rtx 4090", true)).toBe("low");
        expect(renderScale(0.8, 1, 1920, true)).toBeCloseTo(1280 / 1920);
        expect(renderScale(0.8, 2, 960, true)).toBe(0.8);
        expect(renderScale(1.5, 2, 1920, false)).toBe(1.5);
    });
});
