// @vitest-environment jsdom

/**
 * Hanging up takes the reader out of the room's list at once (BUG-0193).
 *
 * The lists outside a call are copies of the server's last answer, so the
 * render that took the call view away drew the reader's own face in the room
 * they had just left, until the leave came back round. Every render after the
 * press is checked here, including a stale answer that lands after it, and a
 * switch from one room to another.
 */

import type { VoicePresence } from "@/lib/chat/meetings";
import type { CallSession } from "@/app/(app)/chat/call-hold";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const VIEWER = "019f0000-0000-7000-8000-000000000001";
const OTHER = "019f0000-0000-7000-8000-000000000002";
const ROOM_A: CallSession = {
    meetingId: "019f8506-683f-7dd0-9c13-1e9ee9237fe3",
    channelId: "019f8506-21f4-7173-a097-47c1fe63a88b",
    title: "Lounge"
};
const ROOM_B: CallSession = {
    meetingId: "019f8506-683f-7dd0-9c13-1e9ee9237fe4",
    channelId: "019f8506-21f4-7173-a097-47c1fe63a88c",
    title: "Gaming"
};

function seat(userId: string, name: string): VoicePresence {
    return {
        id: `p-${name}`,
        name,
        userId,
        muted: false,
        deafened: false,
        streaming: false,
        serverMuted: false,
        serverDeafened: false
    };
}

const fixture = vi.hoisted(() => ({
    answer: {} as Record<string, VoicePresence[]>,
    call: { ended: false, displaced: false },
    desktop: null as null | {
        setVoiceState: (state: unknown) => Promise<boolean>;
        onVoiceAction: () => () => void;
    }
}));

vi.mock("@/app/(app)/chat/chat-polls", () => ({
    fetchVoicePresence: async () => fixture.answer
}));
vi.mock("@/app/(app)/chat/use-call", () => ({ useCall: () => fixture.call }));
vi.mock("@/app/(app)/chat/call-recorder", () => ({
    useCallRecorder: () => ({ running: false, stop: () => undefined })
}));
vi.mock("@/app/(app)/chat/call-audio", () => ({ CallAudio: () => null }));
vi.mock("@/app/(app)/chat/recording-panel", () => ({ RecordingPanel: () => null }));
vi.mock("@/app/(app)/chat/use-chat-stream", () => ({ useChatStream: () => undefined }));
vi.mock("@/components/presence-store", () => ({ usePresenceRefresh: () => () => undefined }));
vi.mock("@/lib/call-sounds", () => ({ playCallSound: () => undefined }));
vi.mock("@/lib/desktop-bridge", async (original) => ({
    ...(await original<typeof import("@/lib/desktop-bridge")>()),
    desktopBridge: () => fixture.desktop
}));

import { useVoiceRooms } from "@/app/(app)/chat/voice-rooms";
import { resetDepartures, restoreLeft } from "@/app/(app)/chat/call-departures";
import { CallProvider, useCallHold } from "@/app/(app)/chat/call-session";

/** Every render: which room the reader was in, and who each room listed. */
const frames: { in: string | null; rooms: Record<string, string[]> }[] = [];
let readAgain: () => void = () => undefined;

function Rail() {
    const { session, enter, leave } = useCallHold();
    const { inRoom, read } = useVoiceRooms([ROOM_A.channelId, ROOM_B.channelId]);
    readAgain = read;
    frames.push({
        in: session?.channelId ?? null,
        rooms: Object.fromEntries(
            Object.entries(inRoom).map(([id, people]) => [id, people.map((p) => p.name)])
        )
    });
    return (
        <>
            <button type="button" onClick={() => enter(ROOM_A, false)}>
                join a
            </button>
            <button type="button" onClick={() => enter(ROOM_B, false)}>
                join b
            </button>
            <button type="button" onClick={leave}>
                hang up
            </button>
            <ul aria-label="room a">
                {(inRoom[ROOM_A.channelId] ?? []).map((p) => (
                    <li key={p.id}>{p.name}</li>
                ))}
            </ul>
        </>
    );
}

/** Who a room listed in every render where the reader was not in it, from the
 *  render index given on. */
function seenOutside(channelId: string, from: number): string[] {
    return frames
        .slice(from)
        .filter((frame) => frame.in !== channelId)
        .flatMap((frame) => frame.rooms[channelId] ?? []);
}

async function settle() {
    await act(async () => {
        await Promise.resolve();
    });
}

beforeEach(() => {
    frames.length = 0;
    fixture.call = { ended: false, displaced: false };
    fixture.desktop = null;
    resetDepartures();
});

afterEach(() => {
    cleanup();
    resetDepartures();
});

describe("leaving a voice room", () => {
    it("never draws the reader in the room after hang-up, even from a stale answer", async () => {
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me"), seat(OTHER, "Ana")] };
        render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        await settle();
        expect(screen.getByText("Me")).toBeTruthy();

        const pressedAt = frames.length;
        fireEvent.click(screen.getByText("hang up"));
        expect(screen.queryByText("Me")).toBeNull();
        expect(screen.getByText("Ana")).toBeTruthy();

        // An answer read before the leave lands after it.
        act(() => readAgain());
        await settle();
        expect(screen.queryByText("Me")).toBeNull();

        expect(seenOutside(ROOM_A.channelId, pressedAt)).not.toContain("Me");
        expect(seenOutside(ROOM_A.channelId, pressedAt)).toContain("Ana");
    });

    it("draws the reader again once they walk back into the same room", async () => {
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me")] };
        render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        fireEvent.click(screen.getByText("hang up"));
        await settle();
        expect(screen.queryByText("Me")).toBeNull();

        fireEvent.click(screen.getByText("join a"));
        expect(screen.getByText("Me")).toBeTruthy();
    });

    it("switching rooms leaves no copy of the reader in the first one", async () => {
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me"), seat(OTHER, "Ana")] };
        render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        await settle();

        const switchedAt = frames.length;
        fireEvent.click(screen.getByText("join b"));
        // The server has the reader in both for a moment: the old room's seat
        // is still being given back while the new one is taken.
        fixture.answer = {
            [ROOM_A.channelId]: [seat(VIEWER, "Me"), seat(OTHER, "Ana")],
            [ROOM_B.channelId]: [seat(VIEWER, "Me")]
        };
        act(() => readAgain());
        await settle();

        const after = frames.slice(switchedAt);
        expect(after.every((frame) => frame.in === ROOM_B.channelId)).toBe(true);
        expect(after.flatMap((frame) => frame.rooms[ROOM_A.channelId] ?? [])).not.toContain("Me");
        // Sitting in the new room, the reader is drawn there.
        expect(frames.at(-1)?.rooms[ROOM_B.channelId]).toEqual(["Me"]);
    });

    it("a moderator showing the reader out takes them out of the list too", async () => {
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me")] };
        const { rerender } = render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        await settle();

        fixture.call = { ended: true, displaced: false };
        rerender(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        await settle();
        expect(frames.at(-1)?.in).toBeNull();
        expect(screen.queryByText("Me")).toBeNull();
    });

    it("another device taking the seat leaves the reader drawn in the room", async () => {
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me")] };
        const { rerender } = render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        await settle();

        fixture.call = { ended: true, displaced: true };
        rerender(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        await settle();
        expect(frames.at(-1)?.in).toBeNull();
        expect(screen.getByText("Me")).toBeTruthy();
    });
    it("draws the reader back in the room when the seat could not be given back", async () => {
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me"), seat(OTHER, "Ana")] };
        render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        await settle();
        fireEvent.click(screen.getByText("hang up"));
        expect(screen.queryByText("Me")).toBeNull();

        // What the call does when the server refused the leave.
        act(() => restoreLeft(ROOM_A.meetingId));
        expect(screen.getByText("Me")).toBeTruthy();
    });

    it("clears the desktop voice widget in the same commit as the hang-up", async () => {
        const sent: unknown[] = [];
        fixture.desktop = {
            setVoiceState: async (state) => {
                sent.push(state);
                return true;
            },
            onVoiceAction: () => () => undefined
        };
        fixture.answer = { [ROOM_A.channelId]: [seat(VIEWER, "Me")] };
        render(
            <CallProvider viewerId={VIEWER}>
                <Rail />
            </CallProvider>
        );
        fireEvent.click(screen.getByText("join a"));
        await settle();
        sent.length = 0;

        fireEvent.click(screen.getByText("hang up"));
        expect(sent).toEqual([null]);
    });
});
