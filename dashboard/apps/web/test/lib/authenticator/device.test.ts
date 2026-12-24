/**
 * The device the setup step is read on decides which stores it offers, and whether
 * the "open in app" action and the in-app link handling apply.
 */

import { describe, expect, it } from "vitest";
import { detectDevice } from "@/lib/authenticator/device";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15";

describe("detectDevice", () => {
    it("reads an iPhone as ios and handheld", () => {
        expect(detectDevice({ userAgent: IPHONE })).toMatchObject({ platform: "ios", handheld: true });
    });

    it("reads an Android phone as android and handheld", () => {
        expect(detectDevice({ userAgent: ANDROID })).toMatchObject({ platform: "android", handheld: true });
    });

    it("reads an iPad that reports itself as a Mac as ios", () => {
        expect(detectDevice({ userAgent: MAC, touchPoints: 5 })).toMatchObject({
            platform: "ios",
            handheld: true
        });
    });

    it("reads a Mac without touch as desktop", () => {
        expect(detectDevice({ userAgent: MAC, touchPoints: 0 })).toMatchObject({
            platform: "desktop",
            handheld: false
        });
    });

    it("reads Windows as desktop", () => {
        expect(detectDevice({ userAgent: WINDOWS })).toMatchObject({ platform: "desktop", handheld: false });
    });

    it("reads no facts (server render) as desktop", () => {
        expect(detectDevice(null)).toEqual({
            platform: "desktop",
            handheld: false,
            inDesktopApp: false,
            inPhoneApp: false
        });
    });

    it("recognizes the desktop app", () => {
        const agent = `${WINDOWS} Polaris/1.2.3 Electron/30.0.0`;
        expect(detectDevice({ userAgent: agent })).toMatchObject({ inDesktopApp: true, inPhoneApp: false });
    });

    it("does not take plain Electron for the desktop app", () => {
        expect(detectDevice({ userAgent: `${WINDOWS} Electron/30.0.0` }).inDesktopApp).toBe(false);
    });

    it("recognizes the phone app on Android and iOS", () => {
        const android = detectDevice({ userAgent: `${ANDROID} PolarisMobile/1.0 (Android)` });
        expect(android).toMatchObject({ platform: "android", inPhoneApp: true, inDesktopApp: false });
        const ios = detectDevice({ userAgent: `${IPHONE} PolarisMobile/1.0 (iOS)` });
        expect(ios).toMatchObject({ platform: "ios", inPhoneApp: true, inDesktopApp: false });
    });
});
