/**
 * Pins the connect-time options: the defaults a person gets with nothing
 * stored, a stored row that went stale keeps every field still valid, and what
 * the options turn into for RDP and VNC. The redirection list never claims a
 * channel the stack does not carry.
 */
import { describe, expect, it } from "vitest";
import {
    DEFAULT_SESSION_OPTIONS,
    KEYBOARD_LAYOUTS,
    REDIRECTIONS,
    normalizeSessionOptions,
    rdpSettings,
    sessionOptionsSchema,
    vncSettings
} from "@polaris-app/remote-desktops/src/model/session-options";

describe("session options", () => {
    it("defaults with nothing stored", () => {
        expect(DEFAULT_SESSION_OPTIONS).toEqual({ audio: "here", volume: 80, keyboardLayout: 0, keyboardCapture: true, clipboard: true, printers: false });
        for (const raw of [undefined, null, "x", 3, [], {}]) expect(normalizeSessionOptions(raw)).toEqual(DEFAULT_SESSION_OPTIONS);
    });

    it("keeps the valid fields of a stale row and resets the rest", () => {
        expect(normalizeSessionOptions({ audio: "remote", volume: 30, keyboardLayout: 0x0abc, printers: true, extra: 1 })).toEqual({
            ...DEFAULT_SESSION_OPTIONS,
            volume: 30,
            printers: true
        });
        expect(normalizeSessionOptions({ volume: 101, clipboard: "yes" })).toEqual(DEFAULT_SESSION_OPTIONS);
    });

    it("refuses invalid input on save", () => {
        for (const bad of [{ volume: -1 }, { volume: 2.5 }, { audio: "remote" }, { keyboardLayout: 1 }, { clipboard: 1 }]) expect(sessionOptionsSchema.safeParse(bad).success).toBe(false);
        expect(sessionOptionsSchema.parse({ keyboardLayout: 0x040a, audio: "off" })).toMatchObject({ keyboardLayout: 0x040a, audio: "off" });
    });

    it("maps to RDP settings", () => {
        expect(rdpSettings(DEFAULT_SESSION_OPTIONS)).toEqual({ clipboard: true, keyboardLayout: 0, audioGain: 0.8, printers: false });
        expect(rdpSettings({ ...DEFAULT_SESSION_OPTIONS, audio: "off", clipboard: false, keyboardLayout: 0x0407, printers: true })).toEqual({
            clipboard: false,
            keyboardLayout: 0x0407,
            audioGain: null,
            printers: true
        });
        expect(rdpSettings({ ...DEFAULT_SESSION_OPTIONS, volume: 0 }).audioGain).toBe(0);
    });

    it("maps to VNC as the clipboard only", () => {
        expect(vncSettings({ ...DEFAULT_SESSION_OPTIONS, clipboard: false })).toEqual({ clipboard: false });
    });

    it("lists unique layouts and an honest redirection table", () => {
        expect(new Set(KEYBOARD_LAYOUTS.map((layout) => layout.id)).size).toBe(KEYBOARD_LAYOUTS.length);
        const unsupported = REDIRECTIONS.filter((item) => !item.supported).map((item) => item.id);
        expect(unsupported).toEqual(["audioRemote", "microphone", "drives", "usb", "smartCards"]);
    });
});
