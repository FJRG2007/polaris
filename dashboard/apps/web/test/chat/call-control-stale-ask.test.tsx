// @vitest-environment jsdom

/**
 * The sharer's consent dialog for a call-control ask must not linger once the
 * ask is stale, so nobody can be asked to allow control on behalf of someone
 * who already left, and an unanswered ask does not sit forever. Regression
 * test for 37f8e3dbe3 ("Isolate call control input and expire stale consent
 * asks"): before that fix the queue never re-checked an ask already being
 * decided, so it stayed on screen for a seat that had left the call, and had
 * no timer of its own to retire it.
 */

import type { CallState } from "@/app/(app)/chat/call-state";
import { CallControlProvider } from "@/app/(app)/chat/call-control";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROL_ASK_MS, controlRequestId } from "@/lib/chat/call-control";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/lib/desktop-bridge", () => ({
    desktopBridge: () => ({
        remoteControl: {
            available: () => Promise.resolve(true),
            start: vi.fn(async () => true),
            stop: vi.fn(async () => undefined),
            input: vi.fn(),
            onStopped: () => () => undefined
        }
    })
}));

vi.mock("@/lib/apps/app-integrations", () => ({ callControlRoute: () => "/api/call-control" }));

type Deliver = (from: string, raw: unknown) => void;

/** A call with these seats present, and a way to push a control message into it
 *  as the other participant's browser would send it over the data channel. */
function callWith(ids: string[]): { call: CallState; deliver: Deliver } {
    let deliver: Deliver = () => undefined;
    const call = {
        participantId: "seat-sharer",
        meeting: {
            hostId: "seat-sharer",
            participants: ids.map((id) => ({ id, userId: id, name: id, admission: "admitted" }))
        },
        states: new Map(),
        sharing: true,
        roomName: "room-1",
        sendControl: vi.fn(),
        listenControl: (listener: Deliver) => {
            deliver = listener;
            return () => {
                deliver = () => undefined;
            };
        },
        setControlOffer: vi.fn()
    } as unknown as CallState;
    return { call, deliver: (from, raw) => deliver(from, raw) };
}

beforeEach(() => {
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ host: true, help: true }))
    );
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe("the sharer's consent dialog", () => {
    it("closes on its own once the asker has left the call", async () => {
        const { call, deliver } = callWith(["seat-sharer", "seat-asker"]);
        const { rerender } = render(<CallControlProvider call={call}>{null}</CallControlProvider>);
        // The "offering" effect resolves the desktop's `available()` promise before
        // an incoming ask is queued rather than denied outright.
        await waitFor(() => expect(call.setControlOffer).toHaveBeenCalledWith(true));

        act(() =>
            deliver("seat-asker", { kind: "control-ask", id: controlRequestId(), pub: "AAAA" })
        );
        await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
        expect(call.sendControl).not.toHaveBeenCalled();

        const left = callWith(["seat-sharer"]).call;
        rerender(
            <CallControlProvider call={{ ...call, meeting: left.meeting } as CallState}>
                {null}
            </CallControlProvider>
        );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("closes on its own once it has sat unanswered past CONTROL_ASK_MS", async () => {
        // Faked before the ask arrives: the expiry timer the fix adds is set up
        // by the same effect that shows the dialog, so it has to be a fake timer
        // from the start for advancing time to reach it.
        vi.useFakeTimers();
        const { call, deliver } = callWith(["seat-sharer", "seat-asker"]);
        render(<CallControlProvider call={call}>{null}</CallControlProvider>);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(call.setControlOffer).toHaveBeenCalledWith(true);

        act(() =>
            deliver("seat-asker", { kind: "control-ask", id: controlRequestId(), pub: "AAAA" })
        );
        expect(screen.getByRole("dialog")).toBeTruthy();

        await act(async () => {
            await vi.advanceTimersByTimeAsync(CONTROL_ASK_MS + 100);
        });
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
