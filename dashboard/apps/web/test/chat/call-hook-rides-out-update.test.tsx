// @vitest-environment jsdom

/**
 * The call hook itself, across a dashboard that goes away and comes back.
 *
 * The seat and the stream are what an update takes from a tab whose media never
 * stopped. Pinned here, through `useSfuCall`: only the server's refusal ends the
 * call, a dead stream is opened again while the call is on and left alone once it
 * is over, and a seat asked for as somebody hangs up is given back.
 */

import type { ReactNode } from "react";
import { ToastProvider } from "@polaris/ui";
import { withMessages } from "../setup/i18n";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MEETING = "019f8506-683f-7dd0-9c13-1e9ee9237fe3";
const BEAT_MS = 10_000;

const seated = {
    meeting: { id: MEETING, ended: false, participants: [] },
    participantId: "p1"
};
const readCall = vi.fn(async (): Promise<unknown> => seated);
vi.mock("@/app/(app)/chat/call-requests", () => ({
    readCall: () => readCall(),
    callTicket: async () => ({ waiting: true }),
    claimCall: async () => ({}),
    licensedFilter: async () => null,
    ownVoice: async () => null
}));
vi.mock("@/app/(app)/chat/meeting-actions", () => ({}));

class FakeStream {
    static readonly CLOSED = 2;
    static opened: FakeStream[] = [];
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly url: string) {
        FakeStream.opened.push(this);
    }
    close(): void {
        this.readyState = FakeStream.CLOSED;
    }
    refuse(): void {
        this.readyState = FakeStream.CLOSED;
        this.onerror?.();
    }
    say(frame: object): void {
        this.onmessage?.({ data: JSON.stringify(frame) });
    }
}

/** What the seat route answers to a tab asking for its seat again. */
let retake: () => Promise<Response>;
const asked: string[] = [];

const { useSfuCall } = await import("@/app/(app)/chat/use-sfu-call");

const wrapper = ({ children }: { children: ReactNode }) =>
    withMessages(<ToastProvider>{children}</ToastProvider>);

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const latest = () => FakeStream.opened.at(-1)!;
const status = (code: number) => async () => new Response(null, { status: code });

async function joined() {
    const view = renderHook(({ id }: { id: string | null }) => useSfuCall(id, { video: false }), {
        wrapper,
        initialProps: { id: MEETING as string | null }
    });
    await pass(0);
    return view;
}

/** The roster answers that this tab has no seat, once. */
async function swept(): Promise<void> {
    readCall.mockResolvedValueOnce({ gone: true });
    act(() => latest().say({ kind: "roster" }));
    await pass(0);
}

beforeEach(() => {
    vi.useFakeTimers();
    asked.length = 0;
    FakeStream.opened = [];
    readCall.mockClear();
    retake = status(204);
    vi.stubGlobal("EventSource", FakeStream);
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
        if (!String(url).endsWith(`/meetings/${MEETING}/seat`)) return new Response("{}");
        if (init?.method === "DELETE") {
            asked.push("leave");
            return new Response(null, { status: 204 });
        }
        if (!(JSON.parse(String(init?.body)) as { rejoin?: boolean }).rejoin)
            return new Response(null, { status: 204 });
        asked.push("retake");
        return retake();
    });
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("a seat swept under a tab still in the call", () => {
    it("is taken back, and the call goes on", async () => {
        const { result } = await joined();
        await swept();

        expect(asked).toEqual(["retake"]);
        expect(result.current.ended).toBe(false);
        expect(readCall).toHaveBeenCalledTimes(3);
    });

    it("does not end the call when the dashboard is away", async () => {
        const { result } = await joined();

        retake = status(502);
        await swept();
        expect(result.current.ended).toBe(false);

        retake = async () => Promise.reject(new TypeError("network"));
        await swept();
        expect(asked).toEqual(["retake", "retake"]);
        expect(result.current.ended).toBe(false);
    });

    it("ends the call when the server refuses it", async () => {
        const { result } = await joined();
        retake = status(410);
        await swept();

        expect(result.current.ended).toBe(true);
    });

    it("is given back when somebody hung up while it was asked for", async () => {
        const view = await joined();
        let answer!: (response: Response) => void;
        retake = () => new Promise((resolve) => (answer = resolve));
        await swept();

        view.rerender({ id: null });
        await pass(0);
        expect(asked).toEqual(["retake", "leave"]);

        answer(new Response(null, { status: 204 }));
        await pass(0);
        expect(asked).toEqual(["retake", "leave", "leave"]);
    });

    it("is left to the device that took the call", async () => {
        const view = await joined();
        let answer!: (response: Response) => void;
        retake = () => new Promise((resolve) => (answer = resolve));
        await swept();

        act(() => latest().say({ kind: "claimed", deviceId: "another-device" }));
        view.rerender({ id: null });
        answer(new Response(null, { status: 204 }));
        await pass(0);

        expect(asked).toEqual(["retake"]);
    });
});

describe("the call's stream", () => {
    it("is opened again after the browser gives up on it", async () => {
        await joined();
        expect(FakeStream.opened).toHaveLength(1);

        latest().refuse();
        await pass(1_000);
        expect(FakeStream.opened).toHaveLength(2);

        latest().refuse();
        await pass(1_999);
        expect(FakeStream.opened).toHaveLength(2);
        await pass(1);
        expect(FakeStream.opened).toHaveLength(3);
    });

    it("is left alone once the call is over, and so is the seat", async () => {
        const { result } = await joined();
        act(() => latest().say({ kind: "ended" }));
        expect(result.current.ended).toBe(true);
        retake = status(410);

        latest().refuse();
        await pass(BEAT_MS * 12);

        expect(FakeStream.opened).toHaveLength(1);
        expect(asked).toEqual([]);
    });
});
