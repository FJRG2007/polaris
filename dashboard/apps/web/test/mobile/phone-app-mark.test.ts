// @vitest-environment jsdom
/**
 * Inside the phone apps the page marks itself (`<html data-phone-app>`) and
 * drops the effects that cost a phone every frame (BUG-0334); a browser - on a
 * desktop or on the same phone - is never marked and keeps them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPhoneAppAgent, PHONE_APP_SCRIPT } from "@/lib/phone-app-mark";

const WEBVIEW =
    "Mozilla/5.0 (Linux; Android 14; Pixel 7a Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_APP = `${WEBVIEW} PolarisMobile/0.1.22 (Android)`;
const IOS_APP =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 PolarisMobile/0.1.5 (iOS)";
const PHONE_CHROME =
    "Mozilla/5.0 (Linux; Android 14; Pixel 7a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const DESKTOP =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-phone-app");
});

function runScriptAs(agent: string): void {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
    // The exact text the document head runs.
    new Function(PHONE_APP_SCRIPT)();
}

describe("the phone app's mark", () => {
    it("is the Android and the iOS app, and no browser", () => {
        expect(isPhoneAppAgent(ANDROID_APP)).toBe(true);
        expect(isPhoneAppAgent(IOS_APP)).toBe(true);
        expect(isPhoneAppAgent(WEBVIEW)).toBe(false);
        expect(isPhoneAppAgent(PHONE_CHROME)).toBe(false);
        expect(isPhoneAppAgent(DESKTOP)).toBe(false);
    });

    it("is written on the document by the inline script inside the app, and only there", () => {
        runScriptAs(PHONE_CHROME);
        expect(document.documentElement.hasAttribute("data-phone-app")).toBe(false);
        runScriptAs(ANDROID_APP);
        expect(document.documentElement.hasAttribute("data-phone-app")).toBe(true);
    });
});

describe("what the mark turns off", () => {
    const css = readFileSync(join(__dirname, "../../src/app/globals.css"), "utf8");
    /** The profile decorations that loop forever, as globals.css declares them. */
    const looping = [...css.matchAll(/^\.(profile-[a-z-]+)\s*\{[^}]*animation:[^;]*\binfinite\b/gm)].map(
        ([, name]) => name!
    );

    it("finds the looping decorations to check", () => {
        expect(looping).toEqual(expect.arrayContaining(["profile-spin", "profile-name-flow"]));
    });

    it("holds every looping decoration still inside the app", () => {
        for (const name of looping) {
            expect(css, name).toMatch(
                new RegExp(`html\\[data-phone-app\\] \\.${name}\\b[^{]*\\{[^}]*(animation: none|display: none)`)
            );
        }
    });

    it("drops the dialog overlay's blur inside the app, and the overlay still carries that class", () => {
        const surface = readFileSync(join(__dirname, "../../../../packages/ui/src/components/dialog-surface.ts"), "utf8");
        expect(surface).toContain("backdrop-blur-[2px]");
        expect(css).toContain("html[data-phone-app] .backdrop-blur-\\[2px\\] {");
        expect(css).toMatch(/\.backdrop-blur-\\\[2px\\\] \{[^}]*backdrop-filter: none/);
    });
});
