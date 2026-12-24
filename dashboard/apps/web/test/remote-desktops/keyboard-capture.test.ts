/**
 * Pins the session screen's keyboard capture: which capture a page can have,
 * what the toolbar says in each case, and the key values and keysyms the
 * on-screen keyboard and the desktop hook send.
 */
import { describe, expect, it } from "vitest";
import { captureMode, captureStatus, chordEvents, keyFor } from "@polaris-app/remote-desktops/src/screens/keyboard-capture";

const base = { wanted: true, live: true, desktopOn: null, fullscreen: false, released: false } as const;

describe("keyboard capture", () => {
    it("prefers the desktop hook, then the browser lock", () => {
        expect(captureMode({ desktop: true, keyboardLock: true })).toBe("desktop");
        expect(captureMode({ desktop: false, keyboardLock: true })).toBe("browser");
        expect(captureMode({ desktop: false, keyboardLock: false })).toBe("none");
    });

    it("says what happens in each case", () => {
        expect(captureStatus({ ...base, wanted: false, mode: "desktop" })).toBe("off");
        expect(captureStatus({ ...base, live: false, mode: "browser" })).toBe("off");
        expect(captureStatus({ ...base, mode: "desktop" })).toBe("active");
        expect(captureStatus({ ...base, mode: "desktop", released: true })).toBe("released");
        expect(captureStatus({ ...base, mode: "desktop", desktopOn: false })).toBe("unsupported");
        expect(captureStatus({ ...base, mode: "desktop", desktopOn: false, fullscreen: true })).toBe("active");
        expect(captureStatus({ ...base, mode: "browser" })).toBe("needsFullscreen");
        expect(captureStatus({ ...base, mode: "browser", fullscreen: true })).toBe("active");
        expect(captureStatus({ ...base, mode: "none", fullscreen: true })).toBe("unsupported");
    });

    it("maps codes to key values and X11 keysyms", () => {
        expect(keyFor("MetaLeft")).toEqual({ key: "Meta", keysym: 0xffeb });
        expect(keyFor("Tab")).toEqual({ key: "Tab", keysym: 0xff09 });
        expect(keyFor("F1")).toEqual({ key: "F1", keysym: 0xffbe });
        expect(keyFor("F12")).toEqual({ key: "F12", keysym: 0xffc9 });
        expect(keyFor("KeyR")).toEqual({ key: "r", keysym: 0x72 });
        expect(keyFor("Digit4")).toEqual({ key: "4", keysym: 0x34 });
        for (const unknown of ["F13", "Keyr", "Nope", ""]) expect(keyFor(unknown)).toBeNull();
    });

    it("presses a chord in order and releases it in reverse", () => {
        expect(chordEvents(["AltLeft", "Tab"])).toEqual([
            { code: "AltLeft", down: true },
            { code: "Tab", down: true },
            { code: "Tab", down: false },
            { code: "AltLeft", down: false }
        ]);
    });
});
