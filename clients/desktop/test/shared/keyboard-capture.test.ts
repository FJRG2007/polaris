/**
 * Pins what a hook line means and when the hook is on: the scan codes the
 * captured shortcuts arrive as map to the physical `KeyboardEvent.code` the
 * session expects, garbage is ignored, and the hook is on only while the page
 * wants it and the window is in front - off on blur, minimize, Ctrl+Alt+Home
 * and the end of the session.
 */
import { describe, expect, it } from "vitest";
import { captureStep, codeForKey, initialCapture, parseHookLine, type CaptureEvent, type CaptureState } from "@/shared/keyboard-capture";

describe("codeForKey", () => {
    it("maps the shortcuts a capture takes from the system", () => {
        expect(codeForKey(0x5b, 0x5b, 0x01)).toBe("MetaLeft");
        expect(codeForKey(0x5c, 0x5c, 0x01)).toBe("MetaRight");
        expect(codeForKey(0x09, 0x0f, 0x20)).toBe("Tab");
        expect(codeForKey(0x73, 0x3e, 0x20)).toBe("F4");
        expect(codeForKey(0x1b, 0x01, 0)).toBe("Escape");
        expect(codeForKey(0x44, 0x20, 0)).toBe("KeyD");
        expect(codeForKey(0x2c, 0x37, 0x01)).toBe("PrintScreen");
    });

    it("tells the extended half of a pair apart", () => {
        expect(codeForKey(0xa2, 0x1d, 0)).toBe("ControlLeft");
        expect(codeForKey(0xa3, 0x1d, 0x01)).toBe("ControlRight");
        expect(codeForKey(0x0d, 0x1c, 0)).toBe("Enter");
        expect(codeForKey(0x0d, 0x1c, 0x01)).toBe("NumpadEnter");
        expect(codeForKey(0x24, 0x47, 0x01)).toBe("Home");
        expect(codeForKey(0x67, 0x47, 0)).toBe("Numpad7");
    });

    it("falls back to the virtual key when there is no scan code", () => {
        expect(codeForKey(0x5b, 0, 0)).toBe("MetaLeft");
        expect(codeForKey(0x2c, 0, 0)).toBe("PrintScreen");
        expect(codeForKey(0xff, 0, 0)).toBeNull();
    });
});

describe("parseHookLine", () => {
    it("reads key lines", () => {
        expect(parseHookLine("d 91 91 1")).toEqual({ kind: "key", key: { code: "MetaLeft", down: true } });
        expect(parseHookLine("u 9 15 32\r")).toEqual({ kind: "key", key: { code: "Tab", down: false } });
    });

    it("reads the control lines", () => {
        expect(parseHookLine("release")).toEqual({ kind: "release" });
        expect(parseHookLine("ready")).toEqual({ kind: "ready" });
        expect(parseHookLine("failed")).toEqual({ kind: "failed" });
    });

    it("ignores anything else", () => {
        for (const line of ["", "x 1 2 3", "d 1 2", "d -1 2 3", "d a b c", "d 1 2 3 4", "d 255 0 0"]) expect(parseHookLine(line)).toBeNull();
    });
});

function run(start: CaptureState, events: CaptureEvent[]) {
    let state = start;
    const effects: string[] = [];
    for (const event of events) {
        const step = captureStep(state, event);
        state = step.state;
        effects.push(...step.effects);
    }
    return { state, effects };
}

describe("captureStep", () => {
    it("turns the hook on only when wanted and in front", () => {
        expect(run(initialCapture(true), [{ type: "want", on: true }])).toEqual({ state: { phase: "capturing", focused: true }, effects: ["hookOn"] });
        expect(run(initialCapture(false), [{ type: "want", on: true }])).toEqual({ state: { phase: "armed", focused: false }, effects: [] });
        expect(run(initialCapture(false), [{ type: "want", on: true }, { type: "focus" }]).effects).toEqual(["hookOn"]);
    });

    it("never turns on while nobody asked", () => {
        expect(run(initialCapture(false), [{ type: "focus" }, { type: "blur" }, { type: "escape" }]).effects).toEqual([]);
    });

    it("releases on blur and minimize, and takes back on focus", () => {
        const { state, effects } = run(initialCapture(true), [{ type: "want", on: true }, { type: "blur" }, { type: "focus" }, { type: "minimize" }]);
        expect(effects).toEqual(["hookOn", "hookOff", "hookOn", "hookOff"]);
        expect(state.phase).toBe("armed");
    });

    it("Ctrl+Alt+Home releases and tells the page, until the window comes back", () => {
        const released = run(initialCapture(true), [{ type: "want", on: true }, { type: "escape" }]);
        expect(released.effects).toEqual(["hookOn", "hookOff", "notifyRelease"]);
        expect(released.state.phase).toBe("released");
        expect(run(released.state, [{ type: "escape" }]).effects).toEqual([]);
        expect(run(released.state, [{ type: "blur" }, { type: "focus" }]).effects).toEqual(["hookOn"]);
        expect(run(released.state, [{ type: "want", on: true }]).effects).toEqual(["hookOn"]);
    });

    it("the end of the session or the window turns it off for good", () => {
        for (const type of ["sessionEnd", "closed"] as const) {
            const { state, effects } = run(initialCapture(true), [{ type: "want", on: true }, { type }, { type: "focus" }]);
            expect(effects).toEqual(["hookOn", "hookOff"]);
            expect(state.phase).toBe("idle");
        }
        expect(run(initialCapture(true), [{ type: "want", on: true }, { type: "want", on: false }]).effects).toEqual(["hookOn", "hookOff"]);
    });
});
