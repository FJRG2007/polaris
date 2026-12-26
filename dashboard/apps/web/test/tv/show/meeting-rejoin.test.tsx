// @vitest-environment jsdom
/**
 * The TV's seat after the client has given up on the call server: it rejoins
 * with a new ticket, and says it failed once that keeps not working.
 */

import { createRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeetingRoom, REJOIN_WAITS_MS } from "@/app/tv-show/meeting-view";

const rooms: FakeRoom[] = [];
const connected: string[] = [];

class FakeRoom {
    readonly remoteParticipants = new Map();
    private readonly heard = new Map<string, () => void>();
    constructor() {
        rooms.push(this);
    }
    on(event: string, handler: () => void) {
        this.heard.set(event, handler);
        return this;
    }
    emit(event: string) {
        this.heard.get(event)?.();
    }
    async connect(_url: string, token: string) {
        connected.push(token);
    }
    async disconnect() {
        this.emit("disconnected");
    }
}

vi.mock("livekit-client", () => ({
    Room: FakeRoom,
    RoomEvent: new Proxy({}, { get: (_, name) => String(name).toLowerCase() }),
    Track: { Source: {} },
    isE2EESupported: () => true
}));
vi.mock("@/app/(app)/chat/call-e2ee-session", () => ({}));
vi.mock("@/app/(app)/chat/call-address", () => ({ callServerUrl: (url: string) => url }));

const ticket = { url: "/livekit", token: "first", room: "m", encrypted: false };
const words = { joining: "joining", alone: "alone", reconnecting: "reconnecting", screenOf: "{name}" };
const onFail = vi.fn();
const fetched = vi.fn<() => Promise<Response>>();

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function show() {
    const view = render(
        <MeetingRoom ticket={ticket} player={createRef()} words={words} onFail={onFail} />
    );
    await act(() => vi.dynamicImportSettled());
    await pass(0);
    return view;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", fetched);
    rooms.length = 0;
    connected.length = 0;
    onFail.mockClear();
    fetched.mockReset();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("a call on a TV whose connection is given up on", () => {
    it("rejoins with a new ticket", async () => {
        fetched.mockImplementation(async () =>
            Response.json({ room: { ...ticket, token: "second" } })
        );
        const view = await show();
        await act(async () => rooms[0]!.emit("disconnected"));
        expect(view.container.textContent).toBe("reconnecting");
        await pass(REJOIN_WAITS_MS[0]);
        expect(connected).toEqual(["first", "second"]);
        expect(view.container.textContent).toBe("alone");
        expect(onFail).not.toHaveBeenCalled();
    });

    it("fails once the tickets keep being refused, and not before", async () => {
        fetched.mockImplementation(async () => new Response(null, { status: 503 }));
        await show();
        await act(async () => rooms[0]!.emit("disconnected"));
        for (const wait of REJOIN_WAITS_MS) {
            expect(onFail).not.toHaveBeenCalled();
            await pass(wait);
        }
        expect(fetched).toHaveBeenCalledTimes(REJOIN_WAITS_MS.length);
        expect(onFail).toHaveBeenCalledWith(true);
    });

    it("asks for nothing when the page itself leaves", async () => {
        const view = await show();
        view.unmount();
        await pass(60_000);
        expect(fetched).not.toHaveBeenCalled();
    });
});
