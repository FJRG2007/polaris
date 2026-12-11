/**
 * Asking a browser for a screen, and what is remembered about one that cannot
 * carry its sound.
 *
 * The press that opens the picker is spent by the first request, so the retry
 * that follows a rejection is liable to be refused before a picker appears. A
 * browser that has once said it cannot carry a screen's sound is therefore not
 * asked again: the first request has to be the one that works.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.stubGlobal("window", {
    localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key)
    }
});

const asked: MediaStreamConstraints[] = [];
const screen = { id: "screen" } as unknown as MediaStream;
let answer: (constraints: MediaStreamConstraints) => Promise<MediaStream>;

vi.stubGlobal("navigator", {
    mediaDevices: {
        getDisplayMedia: (constraints: MediaStreamConstraints) => {
            asked.push(constraints);
            return answer(constraints);
        }
    }
});

const { openScreen, screenSource } = await import("../../src/app/(app)/chat/call-media");
const quality = await import("../../src/app/(app)/chat/call-quality");

const failure = (name: string) => Object.assign(new Error(name), { name });
/** A browser that takes a picture but rejects the whole request over the sound. */
const pictureOnly = async (constraints: MediaStreamConstraints) => {
    if (constraints.audio) throw failure("NotSupportedError");
    return screen;
};

beforeEach(() => {
    store.clear();
    asked.length = 0;
    answer = async () => screen;
});

describe("asking for a screen", () => {
    it("never offers the tab Polaris is in, which would film the call inside itself", async () => {
        await openScreen({});
        answer = pictureOnly;
        store.clear();
        await openScreen({});
        for (const one of asked) {
            expect(one).toMatchObject({
                selfBrowserSurface: "exclude",
                surfaceSwitching: "include",
                monitorTypeSurfaces: "include"
            });
        }
    });

    it("asks for its sound as well, where nothing says otherwise", async () => {
        await expect(openScreen({})).resolves.toBe(screen);
        expect(asked).toHaveLength(1);
        expect(asked[0]!.audio).toBeTruthy();
    });

    it("asks for that sound without the call in it, so viewers do not hear themselves (BUG-0174)", async () => {
        await openScreen({});
        expect(asked[0]).toMatchObject({
            audio: { restrictOwnAudio: true, suppressLocalAudioPlayback: false },
            systemAudio: "include",
            windowAudio: "window"
        });
    });

    it("asks again for the picture alone where the sound is refused", async () => {
        answer = pictureOnly;
        await expect(openScreen({})).resolves.toBe(screen);
        expect(asked).toHaveLength(2);
        expect(asked[1]!.audio).toBeUndefined();
    });

    it("does not ask that browser for sound a second time", async () => {
        answer = pictureOnly;
        await openScreen({});
        asked.length = 0;
        await expect(openScreen({})).resolves.toBe(screen);
        expect(asked).toHaveLength(1);
        expect(asked[0]!.audio).toBeUndefined();
    });

    it("takes a refusal as the answer, without asking again", async () => {
        answer = async () => {
            throw failure("NotAllowedError");
        };
        await expect(openScreen({})).rejects.toThrow();
        expect(asked).toHaveLength(1);

        // Canceling the picker says nothing about the sound, so the next press
        // still asks for it.
        answer = async () => screen;
        await openScreen({});
        expect(asked[1]!.audio).toBeTruthy();
    });

    it("keeps asking for sound after a capture that failed this once", async () => {
        answer = async (constraints) => {
            if (constraints.audio) throw failure("NotReadableError");
            return screen;
        };
        await expect(openScreen({})).resolves.toBe(screen);
        expect(asked[1]!.audio).toBeUndefined();

        asked.length = 0;
        answer = async () => screen;
        await openScreen({});
        expect(asked[0]!.audio).toBeTruthy();
    });

    it("asks again a browser written down before the note named its build", async () => {
        // What every install wrote until now, kept for good.
        store.set("polaris.call.no-screen-sound", "1");
        await openScreen({});
        expect(asked[0]!.audio).toBeTruthy();
    });
});

describe("a screen larger than 4K", () => {
    /** A screen whose one video track reports `size` and records what it is asked. */
    const sized = (size: { width: number; height: number }) => {
        const applied: MediaTrackConstraints[] = [];
        const track = {
            getSettings: () => size,
            getConstraints: () => ({ frameRate: { ideal: 60 } }),
            applyConstraints: async (want: MediaTrackConstraints) => void applied.push(want)
        };
        return { stream: { getVideoTracks: () => [track] } as unknown as MediaStream, track, applied };
    };

    it("is scaled to 4K's worth of pixels in its own shape, keeping its frame rate, and its own size is remembered", async () => {
        const { stream, track, applied } = sized({ width: 7680, height: 2160 });
        answer = async () => stream;
        await expect(openScreen({})).resolves.toBe(stream);
        expect(applied).toHaveLength(1);
        expect(applied[0]!.frameRate).toEqual({ ideal: 60 });
        expect(applied[0]!.width).toEqual(quality.screenFit({ width: 7680, height: 2160 }).width);
        expect(screenSource(track as unknown as MediaStreamTrack)).toEqual({ width: 7680, height: 2160 });
    });

    it("leaves a 4K screen and an ordinary ultrawide as they are", async () => {
        for (const size of [{ width: 3840, height: 2160 }, { width: 3440, height: 1440 }]) {
            const { stream, applied } = sized(size);
            answer = async () => stream;
            await openScreen({});
            expect(applied).toEqual([]);
        }
    });
});
