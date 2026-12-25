// @vitest-environment jsdom

/**
 * How other people's soundboard sounds play for one listener.
 *
 * Off silences everything and keeps the volume; one person can be turned down
 * apart from their voice; a change reaches a clip already playing; what was
 * stored before these existed still reads as "on, everybody at full"; and the
 * listening half follows the account across devices without a device that
 * already had settings being reset to the defaults.
 */

import * as rules from "@/lib/chat/soundboard";
import * as schema from "@/lib/chat/preference-schema";
import { freshWebStorage } from "../../helpers/memory-storage";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "0193b0f0-0000-7000-8000-0000000000a1";
const BEN = "0193b0f0-0000-7000-8000-0000000000b2";
const KEY = "polaris.chat.soundboard";

const actions = vi.hoisted(() => ({
    chatPreferencesAction: vi.fn(),
    setSoundboardPreferencesAction: vi.fn()
}));
vi.mock("@/app/(app)/chat/preference-actions", () => actions);

const prefs = await import("@/app/(app)/chat/soundboard-prefs");
const { useSoundboardSync } = await import("@/app/(app)/chat/soundboard-sync");

afterEach(cleanup);

beforeEach(() => {
    freshWebStorage();
    actions.chatPreferencesAction.mockReset();
    actions.setSoundboardPreferencesAction.mockReset();
});

describe("how loud one play is", () => {
    const played = { volume: 0.8, userId: ADA };

    it("is nothing while the soundboard is off, whatever the volume", () => {
        expect(rules.playbackVolume(played, { volume: 1, muted: new Set(), enabled: false })).toBe(
            0
        );
    });

    it("is turned down for one person and nobody else", () => {
        const listener = { volume: 0.5, muted: new Set<string>(), people: { [ADA]: 0.5 } };
        expect(rules.playbackVolume(played, listener)).toBeCloseTo(0.2);
        expect(rules.playbackVolume({ volume: 0.8, userId: BEN }, listener)).toBeCloseTo(0.4);
    });

    it("reads a listener written before the switch as on, everybody at full", () => {
        expect(rules.playbackVolume(played, { volume: 1, muted: new Set() })).toBeCloseTo(0.8);
    });
});

describe("the listener's soundboard settings", () => {
    it("read a record stored before the switch and per-person volumes as on", () => {
        window.localStorage.setItem(KEY, JSON.stringify({ volume: 0.4, muted: [ADA] }));
        const read = prefs.soundboardPrefs();
        expect(read.enabled).toBe(true);
        expect(read.volume).toBe(0.4);
        expect(read.people).toEqual({});
    });

    it("drop a per-person volume that is not a level", () => {
        window.localStorage.setItem(
            KEY,
            JSON.stringify({ people: { [ADA]: "loud", [BEN]: 0.3, x: null, y: 5 } })
        );
        expect(prefs.soundboardPrefs().people).toEqual({ [BEN]: 0.3 });
    });

    it("switch off without losing the volume", () => {
        prefs.setSoundboardVolume(0.35);
        prefs.setSoundboardEnabled(false);
        expect(prefs.soundboardPrefs()).toMatchObject({ enabled: false, volume: 0.35 });
        prefs.setSoundboardEnabled(true);
        expect(prefs.soundboardPrefs()).toMatchObject({ enabled: true, volume: 0.35 });
    });

    it("keep one person's volume, and forget it back at full", () => {
        prefs.setPersonSoundVolume(ADA, 0.25);
        expect(prefs.soundboardPrefs().people).toEqual({ [ADA]: 0.25 });
        prefs.setPersonSoundVolume(ADA, 3);
        expect(prefs.soundboardPrefs().people).toEqual({});
    });

    it("hand the player everything it needs", () => {
        prefs.setSoundboardMuted(BEN, true);
        prefs.setPersonSoundVolume(ADA, 0.5);
        const listener = prefs.soundListener();
        expect(rules.playbackVolume({ volume: 1, userId: ADA }, listener)).toBe(0.5);
        expect(rules.playbackVolume({ volume: 1, userId: BEN }, listener)).toBe(0);
    });
});

describe("a clip already playing", () => {
    let made: { volume: number; paused: boolean }[] = [];

    class FakeAudio {
        volume = 1;
        preload = "";
        paused = true;
        src: string;
        constructor(src: string) {
            this.src = src;
            made.push(this);
        }
        addEventListener() {
            // Ends and errors are not part of what is tested here.
        }
        play() {
            this.paused = false;
            return Promise.resolve();
        }
        pause() {
            this.paused = true;
        }
    }

    beforeEach(() => {
        made = [];
        vi.stubGlobal("Audio", FakeAudio);
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response("RIFF", { status: 200 }))
        );
        vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:clip" }));
    });

    afterEach(() => vi.unstubAllGlobals());

    it("follows the listener turning the person down, then muting them", async () => {
        const player = await import("@/app/(app)/chat/soundboard-player");
        const played = { volume: 1, userId: ADA };
        const tune = () => rules.playbackVolume(played, prefs.soundListener());
        await player.playClip("default:applause", { volume: tune(), channel: ADA, tune });
        const sounding = made.find((element) => !element.paused);
        expect(sounding?.volume).toBe(1);

        prefs.setPersonSoundVolume(ADA, 0.3);
        expect(sounding?.volume).toBeCloseTo(0.3);

        prefs.setSoundboardMuted(ADA, true);
        expect(sounding?.paused).toBe(true);
        expect(player.clipsPlaying(ADA)).toBe(false);
    });
});

describe("the account's copy", () => {
    const synced: schema.SoundboardSync = {
        enabled: false,
        volume: 0.6,
        muted: [BEN],
        people: { [ADA]: 0.2 }
    };

    it("is read all or nothing, and a chat setting alone still reads as before", () => {
        expect(schema.readChatPreferences({ captionPosition: "below" })).toEqual({
            captionPosition: "below"
        });
        expect(schema.readChatPreferences({ soundboard: synced })).toEqual({
            captionPosition: "above",
            soundboard: synced
        });
        expect(
            schema.readChatPreferences({ soundboard: { ...synced, volume: 4 } }).soundboard
        ).toBeUndefined();
        expect(schema.soundboardSyncSchema.safeParse({ ...synced, muted: "all" }).success).toBe(
            false
        );
    });

    it("is adopted on load when nothing changed here", async () => {
        actions.chatPreferencesAction.mockResolvedValue({
            captionPosition: "above",
            soundboard: synced
        });
        renderHook(() => useSoundboardSync(ADA));
        await waitFor(() => expect(prefs.syncedSoundboard()).toEqual(synced));
        expect(actions.setSoundboardPreferencesAction).not.toHaveBeenCalled();
    });

    it("is filled from this browser when the account never had one", async () => {
        prefs.setSoundboardVolume(0.3);
        actions.chatPreferencesAction.mockResolvedValue({ captionPosition: "above" });
        actions.setSoundboardPreferencesAction.mockResolvedValue({ captionPosition: "above" });
        renderHook(() => useSoundboardSync(ADA));
        await waitFor(() => expect(actions.setSoundboardPreferencesAction).toHaveBeenCalled(), {
            timeout: 3000
        });
        expect(actions.setSoundboardPreferencesAction.mock.calls[0]?.[0]).toMatchObject({
            volume: 0.3
        });
    });

    it("leaves an untouched browser alone when the account never had one", async () => {
        actions.chatPreferencesAction.mockResolvedValue({ captionPosition: "above" });
        renderHook(() => useSoundboardSync(ADA));
        await waitFor(() => expect(actions.chatPreferencesAction).toHaveBeenCalled());
        await new Promise((done) => setTimeout(done, 800));
        expect(actions.setSoundboardPreferencesAction).not.toHaveBeenCalled();
    });

    it("loses to a change made here before the account answered", async () => {
        let answer: (value: unknown) => void = () => undefined;
        actions.chatPreferencesAction.mockReturnValue(new Promise((done) => (answer = done)));
        actions.setSoundboardPreferencesAction.mockResolvedValue({ captionPosition: "above" });
        renderHook(() => useSoundboardSync(ADA));
        prefs.setSoundboardEnabled(false);
        answer({ captionPosition: "above", soundboard: { ...synced, enabled: true } });
        await waitFor(() => expect(actions.setSoundboardPreferencesAction).toHaveBeenCalled(), {
            timeout: 3000
        });
        expect(prefs.soundboardPrefs().enabled).toBe(false);
        expect(actions.setSoundboardPreferencesAction.mock.calls[0]?.[0]).toMatchObject({
            enabled: false
        });
    });
});
