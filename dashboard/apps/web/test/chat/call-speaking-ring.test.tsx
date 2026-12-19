// @vitest-environment jsdom

/**
 * Who is talking is marked once: on the card a person is drawn as, never again
 * on the avatar inside it. A face drawn on its own still carries the ring.
 */

import { CallRoom } from "@/app/(app)/chat/call-room";
import { cleanup, render, screen } from "@testing-library/react";
import type { CallState } from "@/app/(app)/chat/use-call";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recording = { supported: true, seconds: 0, start: () => undefined, stop: () => undefined };
vi.mock("@/app/(app)/chat/call-session", () => ({ useHeldCall: () => ({ recording }) }));
vi.mock("@/app/(app)/chat/meeting-actions", () => ({}));
vi.mock("@/app/(app)/chat/call-activity-actions", () => ({
    callGames: async () => ({ ok: false, reason: "missing" }),
    vouchCallGames: async () => ({ seats: [], now: Date.now() })
}));
vi.mock("@/app/(app)/chat/soundboard-actions", () => ({
    favoriteSoundAction: async () => ({}),
    playSoundAction: async () => ({})
}));
// The panels around the room, which are not what this is about.
const notices: { mic: { short: string; severity: "error" | "warning" } | null } = { mic: null };
vi.mock("@/app/(app)/chat/call-notice-strip", () => ({
    CallNoticeStrip: () => null,
    useCallNotices: () => ({ top: notices.mic, rest: [], consequences: [], mic: notices.mic })
}));
vi.mock("@/app/(app)/chat/call-hands-panel", () => ({ HandStrip: () => null }));
vi.mock("@/app/(app)/chat/call-combine-panel", () => ({
    CombineRequestDialog: () => null,
    CombineStrip: () => null
}));
vi.mock("@/app/(app)/chat/actions", () => ({ searchPeopleAction: async () => ({ people: [] }) }));

/** The call, with only what a room of two and one shared screen needs. Anything
 *  else is a function that does nothing or an empty value. */
function callWith(over: Record<string, unknown> = {}): CallState {
    const base: Record<string, unknown> = {
        participantId: "p-one",
        meeting: {
            hostId: "user-one",
            participants: [
                { id: "p-one", userId: "user-one", name: "Person One", admission: "admitted" },
                { id: "p-two", userId: "user-two", name: "Person Two", admission: "admitted" }
            ]
        },
        screens: new Map(),
        remote: new Map(),
        states: new Map(),
        speaking: new Set(),
        departed: new Set(),
        reactions: [],
        hands: [],
        audioMembers: [],
        localScreen: null,
        localStream: null,
        ended: false,
        error: "",
        micOn: true,
        cameraOn: false,
        microphones: [],
        cameras: [],
        audio: { ok: true },
        moderation: { serverMuted: false, serverDeafened: false },
        ...over
    };
    return new Proxy(base, {
        get: (target, key) => {
            if (typeof key !== "string" || key in target) return target[key as string];
            // The controls: pressed by nobody here.
            return /^(set|toggle|choose|refresh|pick|flip|combine|ask|answer|leave|lower|react|listen|send)/.test(
                key
            )
                ? () => undefined
                : undefined;
        }
    }) as unknown as CallState;
}

beforeEach(() => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ error: "Not in this call." }, { status: 410 }))
    );
});

afterEach(() => {
    cleanup();
    notices.mic = null;
});

/** A stream with one video track, which is all a tile asks of one. */
function videoStream(): MediaStream {
    const track = {
        kind: "video",
        enabled: true,
        muted: false,
        readyState: "live",
        addEventListener() {},
        removeEventListener() {}
    };
    return {
        getVideoTracks: () => [track],
        getAudioTracks: () => [],
        getTracks: () => [track],
        addEventListener() {},
        removeEventListener() {}
    } as unknown as MediaStream;
}

function room(place: "room" | "direct" | "channel", over: Record<string, unknown> = {}) {
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    return render(
        <CallRoom
            meetingId="m1"
            place={place}
            call={callWith({ speaking: new Set(["p-two"]), ...over })}
            onLeave={() => undefined}
            viewerId="user-two"
        />
    );
}

/** Every element drawing the speaking ring. */
const rings = () => [...document.querySelectorAll(".ring-success")];
/** A ring on an avatar that sits inside something else that already has one. */
const doubled = () => rings().filter((ring) => ring.parentElement?.closest(".ring-success"));

describe("the speaking ring", () => {
    for (const place of ["room", "direct", "channel"] as const) {
        it(`${place}: a camera-off person is marked once`, () => {
            room(place);
            expect(rings()).toHaveLength(1);
            expect(doubled()).toEqual([]);
            // A room draws everybody as tiles; a conversation's call with no
            // pictures draws bare faces, and a bare face keeps the ring.
            const bare = place !== "room";
            expect(rings()[0].classList.contains("group/tile")).toBe(!bare);
        });

        it(`${place}: a person sharing a screen is marked once`, () => {
            room(place, { screens: new Map([["p-two", videoStream()]]) });
            expect(rings()).toHaveLength(1);
            expect(rings()[0].classList.contains("group/tile")).toBe(true);
            expect(doubled()).toEqual([]);
        });

        it(`${place}: a person with a camera on is marked once`, () => {
            room(place, { remote: new Map([["p-two", videoStream()]]) });
            expect(rings()).toHaveLength(1);
            expect(rings()[0].classList.contains("group/tile")).toBe(true);
            expect(doubled()).toEqual([]);
        });
    }
});

describe("somebody the call server saw leave", () => {
    // The "left" notice is said the moment the call server drops them, while the
    // roster lists their seat until it is swept: the tile goes with the notice.
    it("is not drawn while the roster still lists them", () => {
        room("channel", { departed: new Set(["p-two"]) });
        expect(screen.queryAllByText("Person Two")).toHaveLength(0);
    });

    it("is drawn again once they are back", () => {
        room("channel", { departed: new Set() });
        expect(screen.queryAllByText("Person Two").length).toBeGreaterThan(0);
    });
});
