/**
 * Keeping the call out of a shared screen's sound (BUG-0174).
 *
 * A screen's sound is a loopback of everything the computer plays, the call
 * included, so everybody watching heard themselves inside the share. The
 * request asks Chromium to leave its own audio out where the system can, and
 * what was actually opened decides whether the sharer is warned.
 */

import { describe, expect, it } from "vitest";
import { canLeaveOwnAudioOut, ownAudioOf, screenAudioRequest } from "../../src/app/(app)/chat/share-audio";

const hints = (platform: string, platformVersion: string) => ({
    platform,
    getHighEntropyValues: async () => ({ platformVersion })
});

describe("the sound half of a screen request", () => {
    it("asks Chromium to leave the call out, raw, and keeps the shared sound playing here", () => {
        expect(screenAudioRequest(true)).toEqual({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                suppressLocalAudioPlayback: false,
                restrictOwnAudio: true
            },
            systemAudio: "include",
            windowAudio: "window"
        });
    });

    it("does not ask where the system cannot, so the sound still opens", () => {
        const request = screenAudioRequest(false) as { audio: Record<string, unknown> };
        expect(request.audio).not.toHaveProperty("restrictOwnAudio");
        expect(request.audio.suppressLocalAudioPlayback).toBe(false);
    });
});

describe("whether the system can leave the browser's sound out", () => {
    it("Windows 11 can, Windows 10 cannot", async () => {
        await expect(canLeaveOwnAudioOut(hints("Windows", "15.0.0"))).resolves.toBe(true);
        await expect(canLeaveOwnAudioOut(hints("Windows", "13.0.0"))).resolves.toBe(true);
        await expect(canLeaveOwnAudioOut(hints("Windows", "10.0.0"))).resolves.toBe(false);
        await expect(canLeaveOwnAudioOut(hints("Windows", "0.3.0"))).resolves.toBe(false);
    });

    it("macOS from 14.2", async () => {
        await expect(canLeaveOwnAudioOut(hints("macOS", "14.2.0"))).resolves.toBe(true);
        await expect(canLeaveOwnAudioOut(hints("macOS", "15.1.0"))).resolves.toBe(true);
        await expect(canLeaveOwnAudioOut(hints("macOS", "14.1.2"))).resolves.toBe(false);
    });

    it("ChromeOS always, Linux never", async () => {
        await expect(canLeaveOwnAudioOut({ platform: "Chrome OS" })).resolves.toBe(true);
        await expect(canLeaveOwnAudioOut(hints("Linux", "6.8.0"))).resolves.toBe(false);
    });

    it("a system that will not say is not asked", async () => {
        await expect(canLeaveOwnAudioOut({ platform: "Windows" })).resolves.toBe(false);
        await expect(canLeaveOwnAudioOut(hints("Windows", ""))).resolves.toBe(false);
        await expect(
            canLeaveOwnAudioOut({
                platform: "Windows",
                getHighEntropyValues: async () => {
                    throw new Error("refused");
                }
            })
        ).resolves.toBe(false);
    });

    it("an engine without client hints ignores the constraint, so it is asked", async () => {
        await expect(canLeaveOwnAudioOut(undefined)).resolves.toBe(true);
    });
});

describe("what the opened sound holds", () => {
    it("a whole-system loopback carries the call", () => {
        expect(ownAudioOf({ deviceId: "loopback" }, { displaySurface: "monitor" })).toBe("included");
        expect(ownAudioOf({ deviceId: "loopbackWithMute" }, { displaySurface: "monitor" })).toBe("included");
        expect(ownAudioOf({ deviceId: "loopbackAllDevices" }, null)).toBe("included");
    });

    it("the process-excluding loopback and one program's sound do not", () => {
        expect(ownAudioOf({ deviceId: "loopbackWithoutChrome" }, { displaySurface: "monitor" })).toBe("excluded");
        expect(ownAudioOf({ deviceId: "applicationLoopback:4242" }, { displaySurface: "window" })).toBe("excluded");
        expect(ownAudioOf({ deviceId: "restrictOwnAudioBrowserLoopback:1" }, { displaySurface: "window" })).toBe(
            "excluded"
        );
    });

    it("the device id wins over the constraint the engine echoes back", () => {
        expect(ownAudioOf({ deviceId: "loopback", restrictOwnAudio: true }, { displaySurface: "monitor" })).toBe(
            "included"
        );
        expect(ownAudioOf({ restrictOwnAudio: true }, { displaySurface: "monitor" })).toBe("excluded");
    });

    it("another tab carries only that tab's sound", () => {
        expect(ownAudioOf({ deviceId: "web-contents-media-stream://1:2" }, { displaySurface: "browser" })).toBe(
            "excluded"
        );
    });

    it("no sound, or a source that does not say, is not guessed at", () => {
        expect(ownAudioOf(null, { displaySurface: "monitor" })).toBe("none");
        expect(ownAudioOf({ deviceId: "a1b2c3" }, null)).toBe("unknown");
    });
});
