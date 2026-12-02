// @vitest-environment jsdom
/**
 * "It mutes me on its own" - BUG-0139.
 *
 * Every way a call's microphone went quiet without the person pressing anything:
 * voice activity listening to the track it had just silenced, a microphone the
 * browser took away and nobody reopened, a shortcut fired by typing, and a mute
 * nobody could tell the reason for.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/chat/voice-settings", () => ({
    voiceSettings: () => ({
        inputMode: "activity",
        pttKey: "Space",
        pttReleaseMs: 0,
        activityThreshold: 0.5,
        advancedActivity: false
    })
}));

// What the browser does: a disabled track hands Web Audio silence.
vi.mock("@/app/(app)/chat/voice-level", () => ({
    measureVoice: (track: { enabled: boolean }) => ({
        read: () => (track.enabled ? 1 : 0),
        stop: () => undefined
    }),
    speaking: (level: number, threshold: number) => level > threshold
}));

const { useVoiceGate } = await import("@/app/(app)/chat/voice-gate");
const { watchMic, reacquireMic, deviceGone, swallowedVoice } = await import("@/app/(app)/chat/mic-watch");
const { muteReasonOf, sayMuteCause, MUTE_CAUSE } = await import("@/app/(app)/chat/mute-cause");
const { peerState, MUTED } = await import("@/app/(app)/chat/call-peer-state");
const { callHotkey } = await import("@/app/(app)/chat/call-hotkeys");

/** A microphone track with the parts the call touches. */
function fakeTrack() {
    const listeners = new Map<string, Set<() => void>>();
    const track = {
        enabled: true,
        muted: false,
        readyState: "live" as MediaStreamTrackState,
        stopped: false,
        clone() {
            const copy = fakeTrack();
            copy.enabled = track.enabled;
            return copy;
        },
        stop() {
            track.stopped = true;
        },
        addEventListener(type: string, listener: () => void) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)?.add(listener);
        },
        removeEventListener(type: string, listener: () => void) {
            listeners.get(type)?.delete(listener);
        },
        fire(type: string) {
            for (const listener of [...(listeners.get(type) ?? [])]) listener();
        },
        listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0)
    };
    return track;
}

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

describe("voice activity", () => {
    it("opens on speech after it has closed the microphone", () => {
        const track = fakeTrack();
        const sent: boolean[] = [];
        renderHook(() =>
            useVoiceGate({
                micOn: true,
                track: track as unknown as MediaStreamTrack,
                setSending: (on) => {
                    // The call's own setter disables the track it listens to.
                    track.enabled = on;
                    sent.push(on);
                }
            })
        );
        // Closed the moment the gate takes over...
        expect(sent[0]).toBe(false);
        // ...and the person talking opens it again. Listening to the track it
        // had just disabled, it heard silence and never did.
        act(() => {
            vi.advanceTimersByTime(200);
        });
        expect(sent).toContain(true);
        expect(track.enabled).toBe(true);
    });
});

describe("a microphone the browser takes away", () => {
    it("is reported when the track ends", () => {
        const track = fakeTrack();
        const trouble = vi.fn();
        watchMic(track, trouble, 1000);
        track.readyState = "ended";
        track.fire("ended");
        expect(trouble).toHaveBeenCalledWith("ended");
        expect(track.listening()).toBe(0);
    });

    it("is reported when it delivers nothing for too long, not for a blip", () => {
        const track = fakeTrack();
        const trouble = vi.fn();
        watchMic(track, trouble, 1000);
        track.muted = true;
        track.fire("mute");
        vi.advanceTimersByTime(500);
        track.muted = false;
        track.fire("unmute");
        vi.advanceTimersByTime(2000);
        expect(trouble).not.toHaveBeenCalled();

        track.muted = true;
        track.fire("mute");
        vi.advanceTimersByTime(1000);
        expect(trouble).toHaveBeenCalledWith("silent");
        expect(trouble).toHaveBeenCalledTimes(1);
    });

    it("stops watching when told to", () => {
        const track = fakeTrack();
        const trouble = vi.fn();
        const stop = watchMic(track, trouble, 1000);
        stop();
        track.fire("ended");
        expect(trouble).not.toHaveBeenCalled();
    });

    it("reopens the same device first, then the system's, and says when neither opens", async () => {
        expect(await reacquireMic("usb-mic", async () => true)).toBe("same");
        const tried: string[] = [];
        expect(
            await reacquireMic("usb-mic", async (id) => {
                tried.push(id);
                return id === "";
            })
        ).toBe("default");
        expect(tried).toEqual(["usb-mic", ""]);
        expect(await reacquireMic("usb-mic", async () => false)).toBe("lost");
        // Already on the system's microphone: reopening it is the same device.
        expect(await reacquireMic("default", async () => true)).toBe("same");
    });

    it("knows an unplugged input from a browser hiding the list", () => {
        const list = [
            { kind: "audioinput", deviceId: "a" },
            { kind: "videoinput", deviceId: "b" }
        ];
        expect(deviceGone("a", list)).toBe(false);
        expect(deviceGone("b", list)).toBe(true);
        expect(deviceGone("a", [])).toBe(false);
        expect(deviceGone(undefined, list)).toBe(false);
    });
});

describe("a filter sending silence", () => {
    it("is caught only when a voice goes in and digital zero comes out", () => {
        expect(swallowedVoice(40, 0)).toBe(true);
        // A quiet room through a noise model: nothing to rebuild.
        expect(swallowedVoice(3, 0)).toBe(false);
        // Talking, and something is going out.
        expect(swallowedVoice(40, 0.001)).toBe(false);
    });
});

describe("why somebody is muted", () => {
    it("travels with the mute and reaches the tile", () => {
        const at = Date.UTC(2026, 10, 30, 10, 42);
        const state = peerState({
            attributes: { [MUTED]: "1", [MUTE_CAUSE]: sayMuteCause("device-lost", at) },
            isMicrophoneEnabled: false
        });
        expect(state.muteReason).toEqual({ cause: "device-lost", at });
    });

    it("says nothing while the microphone is on, or for a value nobody wrote", () => {
        expect(
            peerState({
                attributes: { [MUTED]: "0", [MUTE_CAUSE]: sayMuteCause("you", 1) },
                isMicrophoneEnabled: true
            }).muteReason
        ).toBeNull();
        expect(muteReasonOf({ [MUTE_CAUSE]: "nonsense@12" })).toBeNull();
        expect(muteReasonOf({ [MUTE_CAUSE]: "you" })).toBeNull();
        expect(muteReasonOf({})).toBeNull();
        expect(sayMuteCause(null)).toBe("");
    });
});

describe("the mute shortcut while typing", () => {
    const plain = { ctrlKey: false, metaKey: false, altKey: false, repeat: false };
    const onAltGr = new Map([["chat.toggleMic", ["Mod+Alt+2"]]]);

    it("is not fired by AltGr typing a character", () => {
        // "@" on a Spanish keyboard under Windows: AltGr+2, reported as Ctrl+Alt.
        const at = { ...plain, key: "@", code: "Digit2", ctrlKey: true, altKey: true };
        expect(callHotkey({ ...at, altGraph: true }, onAltGr)).toBeNull();
        // The same chord pressed as Ctrl+Alt is still the shortcut.
        expect(callHotkey(at, onAltGr)).toBe("mic");
    });

    it("is not fired by a dead key or an input method", () => {
        const onF9 = new Map([["chat.toggleMic", ["F9"]]]);
        expect(callHotkey({ ...plain, key: "F9", isComposing: true }, onF9)).toBeNull();
        expect(callHotkey({ ...plain, key: "Dead", code: "Quote" }, onF9)).toBeNull();
        expect(callHotkey({ ...plain, key: "F9" }, onF9)).toBe("mic");
    });
});
