// @vitest-environment jsdom
/**
 * Which call sounds play, and when - Discord's rules: one switch per sound, all
 * on by default; deafened hears nothing but the deafen press itself; a quiet
 * companion plays nothing; arrivals and departures share one beat, so a flap or
 * a crowd walking in is one chime; a viewer is heard only for this browser's
 * own screen.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const played = vi.hoisted(() => [] as string[]);
const scales = vi.hoisted(() => [] as unknown[]);
const rang = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/call-sounds", () => ({
    playCallSound: (name: string, _season?: unknown, scale?: unknown) => {
        played.push(name);
        scales.push(scale);
    },
    startRinging: (...args: unknown[]) => {
        rang.push(args);
        return () => undefined;
    }
}));

const cues = await import("@/lib/call-cues");
const prefs = await import("@/lib/call-cue-prefs");
const volumes = await import("@/app/(app)/chat/call-volumes");

/** This runtime's jsdom has no local storage of its own - see audio-levels. */
function freshStorage(): void {
    const kept = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => kept.get(key) ?? null,
            setItem: (key: string, value: string) => void kept.set(key, value),
            removeItem: (key: string) => void kept.delete(key),
            clear: () => kept.clear()
        }
    });
}

const ALL_ON = prefs.DEFAULT_CALL_CUE_PREFS;
const base = {
    prefs: ALL_ON,
    deafened: false,
    quiet: false,
    now: 10_000,
    lastAt: new Map<string, number>()
};
const SOUNDS = Object.keys(cues.CUE_SWITCH) as cues.CueSound[];

beforeEach(() => {
    freshStorage();
    cues.resetCueBeats();
    played.length = 0;
    scales.length = 0;
    rang.length = 0;
});

describe("the event -> switch table", () => {
    it("maps every call sound to one of Discord's switches, all on by default", () => {
        expect(cues.CUE_SWITCH).toEqual({
            join: "userJoin",
            leave: "userLeave",
            hangUp: "disconnect",
            mute: "mute",
            unmute: "unmute",
            deafen: "deafen",
            undeafen: "undeafen",
            pttOn: "pttActivate",
            pttOff: "pttDeactivate",
            shareOn: "streamStart",
            shareOff: "streamEnd",
            viewerJoin: "viewerJoin",
            viewerLeave: "viewerLeave",
            activityStart: "streamStart",
            activityJoin: "viewerJoin",
            activityLeave: "viewerLeave",
            handUp: "handUp"
        });
        for (const cue of prefs.CALL_CUES) expect(ALL_ON[cue]).toBe(true);
        for (const sound of SOUNDS) expect(cues.cueAllowed(sound, base)).toBe(true);
    });

    it("silences exactly the sound whose switch is off", () => {
        for (const sound of SOUNDS) {
            const off = { ...ALL_ON, [cues.CUE_SWITCH[sound]]: false };
            for (const other of SOUNDS) {
                const shared = cues.CUE_SWITCH[other] === cues.CUE_SWITCH[sound];
                expect(cues.cueAllowed(other, { ...base, prefs: off })).toBe(!shared);
            }
        }
    });

    it("lets only the deafen press itself through while deafened", () => {
        const allowed = SOUNDS.filter((sound) =>
            cues.cueAllowed(sound, { ...base, deafened: true })
        );
        expect(allowed.sort()).toEqual(["deafen", "undeafen"]);
    });

    it("plays nothing on a quiet companion", () => {
        expect(SOUNDS.filter((sound) => cues.cueAllowed(sound, { ...base, quiet: true }))).toEqual(
            []
        );
    });
});

describe("the presence beat", () => {
    it("turns a join/leave flap into one chime, and chimes again after the gap", () => {
        expect(cues.playCue("join", 1_000)).toBe(true);
        expect(cues.playCue("leave", 1_400)).toBe(false);
        expect(cues.playCue("join", 1_800)).toBe(false);
        expect(cues.playCue("leave", 1_000 + cues.PRESENCE_SPACING_MS)).toBe(true);
        expect(played).toEqual(["join", "leave"]);
    });

    it("does not let the beat swallow a press of your own", () => {
        cues.playCue("join", 1_000);
        expect(cues.playCue("mute", 1_001)).toBe(true);
        expect(cues.playCue("unmute", 1_002)).toBe(true);
        expect(cues.playCue("pttOn", 1_003)).toBe(true);
        expect(cues.playCue("pttOff", 1_004)).toBe(true);
    });

    it("joining a call of many is one sound: the roster that follows is inside the beat", () => {
        expect(cues.playCue("join", 5_000)).toBe(true);
        for (let at = 5_010; at < 5_500; at += 50) cues.playCue("join", at);
        expect(played).toEqual(["join"]);
    });

    it("follows the deafen state the call reports", () => {
        cues.setCueContext({ deafened: true, quiet: false });
        expect(cues.playCue("join", 1_000)).toBe(false);
        expect(cues.playCue("undeafen", 1_001)).toBe(true);
        cues.setCueContext({ deafened: false, quiet: false });
        expect(cues.playCue("join", 1_002)).toBe(true);
    });
});

describe("the call's output volume", () => {
    it("plays at the output volume from the headphones' menu, and not at all at zero", () => {
        expect(cues.playCue("mute", 1_000)).toBe(true);
        volumes.setVolumeFor(volumes.OUTPUT_VOLUME_KEY, 0.5);
        expect(cues.playCue("unmute", 1_001)).toBe(true);
        volumes.setVolumeFor(volumes.OUTPUT_VOLUME_KEY, 0);
        expect(cues.playCue("mute", 1_002)).toBe(false);
        expect(played).toEqual(["mute", "unmute"]);
        expect(scales).toEqual([undefined, 0.5]);
    });
});

describe("the switches, stored", () => {
    it("reads a turned-off switch back and keeps new switches on", () => {
        prefs.setCallCue("userJoin", false);
        expect(prefs.callCuePrefs().userJoin).toBe(false);
        expect(cues.playCue("join", 1_000)).toBe(false);
        expect(cues.playCue("leave", 1_001)).toBe(true);
        expect(prefs.parseCallCuePrefs('{"off":["userJoin"]}').userLeave).toBe(true);
    });

    it("reads anything unreadable as the defaults", () => {
        for (const raw of ["", "nope", "{}", '{"off":"userJoin"}', "null"]) {
            expect(prefs.parseCallCuePrefs(raw)).toEqual(ALL_ON);
        }
    });

    it("gates the incoming and outgoing rings on their own switches", () => {
        cues.startCueRing("ring");
        cues.startCueRing("ringBack", 1_234);
        expect(rang).toEqual([["ring"], ["ringBack", 1_234]]);
        prefs.setCallCue("incomingRing", false);
        cues.startCueRing("ring");
        expect(rang).toHaveLength(2);
    });
});

describe("viewers of this browser's screen", () => {
    const at = (entries: [string, string[]][]) => new Map(entries);

    it("counts who put the sharer's screen on their stage, or took it off", () => {
        const change = cues.viewerChange;
        expect(change(at([]), at([["b", ["me"]], ["c", ["x"]]]), "me")).toEqual({
            joined: 1,
            left: 0
        });
        expect(change(at([["b", ["me"]]]), at([["b", []]]), "me")).toEqual({ joined: 0, left: 1 });
        expect(change(at([["b", ["me"]]]), at([["b", ["me", "x"]]]), "me")).toEqual({
            joined: 0,
            left: 0
        });
        expect(change(at([]), at([["me", ["me"]]]), "me")).toEqual({ joined: 0, left: 0 });
    });

    it("says and reads the watching attribute, bounded", () => {
        expect(cues.watchingValue(["screen:b", "camera:x", "screen:a", "screen:"])).toBe("a,b");
        expect(cues.readWatching("a,b")).toEqual(["a", "b"]);
        expect(cues.readWatching(undefined)).toEqual([]);
        const many = Array.from({ length: 1_000 }, (_, i) => `s${i}`).join(",");
        expect(cues.readWatching(many)).toHaveLength(256);
    });
});

describe("the sounds of a game in a call", () => {
    const seen = (entries: [string, string][]) => new Map(entries);

    it("tells a start from a join and a leave", () => {
        const none = seen([]);
        const one = seen([["a", "checkers"]]);
        const two = seen([
            ["a", "checkers"],
            ["b", "checkers"]
        ]);
        expect(cues.activityCue(none, one, "a")).toBe("activityStart");
        expect(cues.activityCue(one, two, "b")).toBe("activityJoin");
        expect(cues.activityCue(two, one, "b")).toBe("activityLeave");
        // A pass renewed is the same game: silent
        expect(cues.activityCue(one, one, "a")).toBeNull();
    });
});
