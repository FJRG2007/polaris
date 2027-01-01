// @vitest-environment jsdom

/**
 * The call with something to watch: one picture on the stage, the others in the
 * strip where a press switches to them, the faces in an even grid when nothing
 * is shared, and a game - party or live - drawn with a surface that has a size.
 */

import { MessagesWrapper } from "../setup/i18n";
import { callBandHeight } from "@/app/(app)/chat/call-band";
import type { CallState } from "@/app/(app)/chat/call-state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CallActivity } from "@/app/(app)/chat/call-activity-panel";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const held = vi.hoisted(() => ({ activity: null as unknown }));

vi.mock("@/app/(app)/chat/call-activity-panel", async (original) => ({
    ...(await original<typeof import("@/app/(app)/chat/call-activity-panel")>()),
    useCallActivity: () => held.activity
}));
vi.mock("@/components/app-extensions/installed-client", async () => {
    const { ArcadeSlot } = await import("../../../arcade/src/screens/extension-slot");
    return {
        AppSlotView: ({ slot, host }: { slot: { kind: string }; host?: never }) =>
            slot.kind === "call-activity" ? (
                <ArcadeSlot slot={slot as never} host={host} />
            ) : (
                <span data-testid="cover" />
            )
    };
});
vi.mock("../../../arcade/src/screens/i18n", () => ({ useArcadeT: () => (key: string) => key }));
vi.mock("../../../arcade/src/screens/kit/styles", () => ({ KitStyles: () => null }));
vi.mock("../../../arcade/src/screens/game-cover", () => ({ GameCover: () => null }));
vi.mock("../../../arcade/src/screens/game-frame", () => ({
    GameFrame: () => <iframe title="game" />
}));
vi.mock("../../../arcade/src/screens/party/remote-match", () => ({
    RemoteMatch: () => <div data-testid="party-surface" />
}));
vi.mock("../../../arcade/src/screens/live/play", () => ({
    LivePlay: ({ fill }: { fill?: boolean }) => (
        <canvas data-testid="live-surface" data-fill={String(Boolean(fill))} />
    )
}));
vi.mock("@/app/(app)/chat/soundboard-actions", () => ({
    favoriteSoundAction: async () => ({}),
    playSoundAction: async () => ({})
}));
vi.mock("@/app/(app)/chat/meeting-actions", () => ({ admitAction: async () => ({}) }));
vi.mock("@/app/(app)/chat/call-activity-actions", () => ({}));
vi.mock("@/app/(app)/chat/actions", () => ({ searchPeopleAction: async () => ({ people: [] }) }));
vi.mock("@/app/(app)/chat/call-session", () => ({ useHeldCall: () => null }));
vi.mock("@/app/(app)/chat/speaker-device", () => ({
    useSpeakers: () => ({ devices: [], chosenId: null, choose: () => undefined })
}));
vi.mock("@/app/(app)/chat/room-tv", () => ({ RoomTvButton: () => null }));
vi.mock("@/lib/call-sounds", () => ({ playCallSound: () => undefined }));
vi.mock("@/components/avatar", () => ({ Avatar: () => <span /> }));
vi.mock("@/components/people-picker", () => ({ PeoplePicker: () => null }));

const { CallRoom } = await import("@/app/(app)/chat/call-room");

const track = {
    kind: "video",
    readyState: "live",
    muted: false,
    addEventListener() {},
    removeEventListener() {}
};
const stream = () =>
    ({
        getAudioTracks: () => [],
        getVideoTracks: () => [track],
        getTracks: () => [track],
        addEventListener() {},
        removeEventListener() {}
    }) as unknown as MediaStream;

function call(screens: readonly string[]): CallState {
    return {
        meeting: {
            hostId: "ada",
            guestToken: null,
            participants: [
                { id: "p-ada", userId: "ada", name: "Ada", admission: "admitted" },
                { id: "p-alan", userId: "alan", name: "Alan", admission: "admitted" },
                { id: "p-grace", userId: "grace", name: "Grace", admission: "admitted" }
            ]
        },
        participantId: "p-ada",
        localStream: null,
        localScreen: null,
        remote: new Map(),
        screens: new Map(screens.map((seat) => [seat, stream()])),
        speaking: new Set(),
        departed: new Set(),
        states: new Map(),
        micOn: true,
        cameraOn: false,
        sharing: false,
        deafened: false,
        moderation: { serverMuted: false, serverDeafened: false },
        ended: false,
        error: "",
        microphones: [],
        cameras: [],
        reactions: [],
        hands: [],
        handRaised: false,
        nearby: new Set(),
        audioRole: null,
        audioMembers: [],
        combineOpen: false,
        combineAsked: null,
        combineRequest: null,
        recording: false,
        audio: { state: "fine" },
        outgoing: null,
        cameraQuality: "auto",
        screenQuality: "auto",
        cameraLevel: "high",
        screenLevel: "high",
        setActivity: () => undefined,
        sendActivity: () => undefined,
        listenActivity: () => () => undefined
    } as unknown as CallState;
}

function activity(game: string | null, playing: boolean): CallActivity {
    const slot = (kind: string) => ({
        app: "arcade",
        kind,
        props: { gameId: game },
        bundle: { src: "/x.js", name: "ArcadeSlot" }
    });
    return {
        session: game ? { game, startedBy: "p-alan", players: ["p-alan"] } : null,
        sessions: game ? [{ game, startedBy: "p-alan", players: ["p-alan"] }] : [],
        mine: null,
        playing,
        answer: {
            ok: true,
            games: game
                ? [{ id: game, name: game, slot: slot("call-activity"), cover: slot("game-cover") }]
                : []
        },
        failed: false,
        busy: false,
        gameName: (id: string) => id,
        nameOf: () => "Alan",
        ask: () => undefined,
        play: vi.fn(),
        leave: () => undefined,
        host: playing
            ? {
                  self: { id: "p-ada", name: "Ada" },
                  onPlayers: () => () => undefined,
                  onState: () => undefined,
                  partySeat: async () => ({ code: "123456", token: "t" })
              }
            : null,
        focused: false,
        setFocused: () => undefined
    } as unknown as CallActivity;
}

const room = (screens: readonly string[]) =>
    render(
        <CallRoom
            meetingId="m1"
            place="channel"
            viewerId="ada"
            call={call(screens)}
            onLeave={() => undefined}
        />,
        { wrapper: MessagesWrapper }
    );

const stage = () => screen.queryByTestId("call-stage");

beforeEach(() => {
    held.activity = activity(null, false);
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
        configurable: true,
        value: () => Promise.resolve()
    });
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ error: "Not in this call." }, { status: 410 }))
    );
});

afterEach(cleanup);

describe("the call stage", () => {
    it("is not there with nothing shared: the people have the panel", () => {
        room([]);
        expect(stage()).toBeNull();
        expect(screen.getByText("Grace")).toBeTruthy();
    });

    it("holds one stream, lists the other in the strip and switches on a press", () => {
        room(["p-alan", "p-grace"]);
        expect(within(stage()!).getByText("Alan - screen")).toBeTruthy();
        expect(within(stage()!).queryByText("Grace - screen")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Show Grace - screen" }));
        expect(within(stage()!).getByText("Grace - screen")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Show Alan - screen" })).toBeTruthy();
    });

    it("puts the strip away and brings it back", () => {
        room(["p-alan", "p-grace"]);
        fireEvent.click(screen.getByRole("button", { name: "Hide participants" }));
        expect(screen.queryByRole("button", { name: "Show Grace - screen" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Show participants" }));
        expect(screen.getByRole("button", { name: "Show Grace - screen" })).toBeTruthy();
    });

    it("offers a running game on a tile of its own, with the way in", () => {
        const offered = activity("checkers", false);
        held.activity = offered;
        room([]);
        expect(screen.getByTestId("cover")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Join" }));
        expect(offered.play).toHaveBeenCalledWith("checkers");
    });

    it("gives each game running a tile, and keeps the one played on the stage", () => {
        const running = activity("checkers", true);
        const other = { game: "gomoku", startedBy: "p-grace", players: ["p-grace"] };
        held.activity = { ...running, sessions: [...running.sessions, other] };
        room([]);
        expect(screen.getAllByRole("button", { name: "Join" })).toHaveLength(1);
        fireEvent.click(screen.getByRole("button", { name: "Join" }));
        expect(running.play).toHaveBeenCalledWith("gomoku");
    });

    it.each([
        ["a party game", "checkers", "party-surface"],
        ["a live game", "tidepool", "live-surface"]
    ])("draws %s with a surface that has a size", async (_, game, surface) => {
        held.activity = activity(game, true);
        room([]);
        const drawn = await screen.findByTestId(surface);
        // The stage keeps a height of its own, and everything down to the game
        // passes it on: under a ceiling with no height the game was drawn at none
        expect(stage()!.className).toContain("min-h-[12rem]");
        expect(drawn.closest("[data-stage-cell]")!.getAttribute("data-stage-cell")).toBe("shown");
        expect(drawn.closest("section")!.className).toContain("size-full");
        expect(callBandHeight("channel", true)).toMatch(/^h-\[\d+%\]$/);
        // The game is sized against its panel, so it plays without full screen
        if (surface === "party-surface") {
            const panel = drawn.closest(".kit-root") as HTMLElement;
            expect(panel.className).toContain("h-full");
        }
    });

    it("mounts the frame of a game that has a page of its own", () => {
        held.activity = activity("new-york", true);
        room([]);
        expect(within(stage()!).getByTitle("game")).toBeTruthy();
    });
});
