/**
 * One game, one pad: asking again joins the session there is, the account that
 * holds a pad can take it back after a reload or a dropped connection, a phone
 * that vanished stops holding it, and its owner can take the game off the TV.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as pads from "@/lib/arcade/phone-pads";
import {
    reconnectDelay,
    RECONNECT_DELAYS_MS
} from "../../../arcade/src/screens/phone-pad-session";

const OWNER = { userId: "owner", name: "Owner" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
    pads.resetPadsForTests();
    vi.useRealTimers();
});

function open(about: Parameters<typeof pads.openPad>[1] = {}) {
    return pads.openPad("owner", { game: "new-york", device: "Living room", ...about })!;
}

describe("a pad's session", () => {
    it("gives a page reloaded in time its own pad back", () => {
        const first = open();
        const stop = pads.listenAsHost(first.id, "owner", () => {})!;
        stop();
        expect(open().id).toBe(first.id);
    });

    it("lets the holding account take it over, and nobody else", () => {
        const pad = open();
        const heard: string[] = [];
        const first = pads.claimPad({ id: pad.id }, OWNER)!;
        pads.listenAsPhone(pad.id, first.token, (event) => heard.push(event.kind));
        const second = pads.claimPad({ id: pad.id }, OWNER)!;
        expect(heard).toContain("taken");
        expect(pads.heldElsewhere(pad.id, first.token)).toBe(true);
        expect(pads.claimPad({ id: pad.id }, { userId: "other", name: "Other" })).toBeNull();
        expect(second.token).not.toBe(first.token);
    });

    it("lets go of a phone whose stream does not come back", () => {
        const pad = open();
        const events: unknown[] = [];
        pads.listenAsHost(pad.id, "owner", (event) => events.push(event));
        const claimed = pads.claimPad({ id: pad.id }, OWNER)!;
        pads.listenAsPhone(pad.id, claimed.token, () => {})!();
        vi.advanceTimersByTime(pads.PHONE_GONE_MS - 1);
        expect(events.at(-1)).toMatchObject({ connected: true });
        vi.advanceTimersByTime(1);
        expect(events.at(-1)).toMatchObject({ connected: false });
    });

    it("tells the phone whether the game is listening", () => {
        const pad = open();
        const claimed = pads.claimPad({ id: pad.id }, OWNER)!;
        const heard: unknown[] = [];
        pads.listenAsPhone(pad.id, claimed.token, (event) => heard.push(event));
        const stop = pads.listenAsHost(pad.id, "owner", () => {})!;
        stop();
        expect(heard).toEqual([
            { kind: "game", listening: false },
            { kind: "game", listening: true },
            { kind: "game", listening: false }
        ]);
    });

    it("stops the game for its owner's phone only", () => {
        const stop = vi.fn();
        const pad = open({ stop });
        const code = pads.offerCode(pad.id, "owner")!.code;
        const guest = pads.claimPad({ code }, { userId: "guest", name: "Guest" })!;
        expect(guest.canStop).toBe(false);
        expect(pads.stopFromPhone(pad.id, guest.token)).toBe(false);
        pads.releasePad(pad.id, guest.token);
        const mine = pads.claimPad({ id: pad.id }, OWNER)!;
        expect(mine.canStop).toBe(true);
        expect(pads.stopFromPhone(pad.id, mine.token)).toBe(true);
        expect(stop).toHaveBeenCalledOnce();
    });
});

describe("the phone coming back", () => {
    it("waits longer each time and then gives up", () => {
        expect(reconnectDelay(0)).toBe(RECONNECT_DELAYS_MS[0]);
        expect(reconnectDelay(RECONNECT_DELAYS_MS.length - 1)).toBe(RECONNECT_DELAYS_MS.at(-1));
        expect(reconnectDelay(RECONNECT_DELAYS_MS.length)).toBeNull();
    });
});
