// @vitest-environment jsdom

/**
 * What the phone controller adds for playing from the sofa: both sticks in the
 * frame, frames off the direct link checked before the game sees them, codes
 * that pair once, the link's offer and answer relayed only to their own pad,
 * and a game that lets go of everything when its phone goes quiet.
 */

import "../../../arcade/game/new-york/engine/setup.js";
import * as pads from "@/lib/arcade/phone-pads";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as input from "../../../arcade/src/screens/phone-pad-input";
import { readLinkFrame } from "../../../arcade/src/screens/phone-pad-link";
import { PhonePad } from "../../../arcade/engine/shooter/input/phone-pad.js";

const guest = { userId: "guest", name: "Guest" };
const still = { axes: [0, 0, 0, 0], buttons: new Array(17).fill(0) };

afterEach(() => {
    pads.resetPadsForTests();
    vi.useRealTimers();
});

describe("the phone's frame", () => {
    it("carries both sticks in the standard layout", () => {
        const frame = input.padFrame({
            stick: { x: 0.5, y: -1 },
            look: { x: -0.25, y: 3 },
            tilt: null,
            buttons: []
        });
        expect(frame.axes).toEqual([0.5, -1, -0.25, 1]);
        expect(frame.buttons).toHaveLength(17);
    });

    it("is refused off the direct link unless it is exactly one", () => {
        expect(readLinkFrame(JSON.stringify(still))).toEqual(still);
        for (const bad of [
            "not json",
            JSON.stringify({ ...still, axes: [0, 0] }),
            JSON.stringify({ ...still, axes: [0, 0, 0, 2] }),
            JSON.stringify({ ...still, extra: 1 }),
            "x".repeat(3000),
            42
        ])
            expect(readLinkFrame(bad)).toBeNull();
    });
});

describe("pairing", () => {
    it("takes a code once, and offers a new one after the phone lets go", () => {
        const opened = pads.openPad("owner")!;
        const claimed = pads.claimPad({ code: opened.code }, guest)!;
        pads.releasePad(claimed.id, claimed.token);
        expect(pads.claimPad({ code: opened.code }, guest)).toBeNull();
        const next = pads.offerCode(opened.id, "owner")!;
        expect(next.code).not.toBe(opened.code);
        expect(pads.claimPad({ code: next.code }, guest)).not.toBeNull();
    });

    it("replaces a code past half its life", () => {
        vi.useFakeTimers();
        const opened = pads.openPad("owner")!;
        vi.advanceTimersByTime(pads.PAD_UNCLAIMED_MS / 4);
        expect(pads.offerCode(opened.id, "owner")!.code).toBe(opened.code);
        vi.advanceTimersByTime(pads.PAD_UNCLAIMED_MS * 0.6);
        expect(pads.offerCode(opened.id, "owner")!.code).not.toBe(opened.code);
    });

    it("relays the link's offer and answer only between the pad's own two ends", () => {
        const opened = pads.openPad("owner")!;
        const host = vi.fn();
        const phone = vi.fn();
        pads.listenAsHost(opened.id, "owner", host);
        const claimed = pads.claimPad({ code: opened.code }, guest)!;
        pads.listenAsPhone(claimed.id, claimed.token, phone);
        expect(pads.sendOffer(claimed.id, "0".repeat(32), "sdp")).toBe(false);
        expect(pads.sendOffer(claimed.id, claimed.token, "offer-sdp")).toBe(true);
        expect(host).toHaveBeenLastCalledWith({ kind: "offer", sdp: "offer-sdp" });
        expect(pads.sendAnswer(claimed.id, "guest", "sdp")).toBe(false);
        expect(pads.sendAnswer(claimed.id, "owner", "answer-sdp")).toBe(true);
        expect(phone).toHaveBeenLastCalledWith({ kind: "answer", sdp: "answer-sdp" });
    });
});

describe("the game's end", () => {
    it("lets go of everything when the phone goes quiet", () => {
        const phone = new PhonePad(window);
        phone.receive({ type: "polaris-game:pad", connected: true, name: "Guest" });
        phone.receive({
            type: "polaris-game:pad-input",
            axes: [1, 0, 0, 0],
            buttons: still.buttons
        });
        const at = phone.pad.timestamp;
        expect(phone.read(at + 1000).axes[0]).toBe(1);
        expect(phone.read(at + 2500).axes[0]).toBe(0);
        expect(phone.connected).toBe(true);
    });
});
