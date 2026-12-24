/** Which codec a picture gets, and when a still screen is sent again (`renderer/support-video`). */

import { describe, expect, it, vi } from "vitest";
import { FramePacer, KEYFRAME_MS, REPEAT_MS, codecsFor } from "../../src/renderer/support-video";

function pacing() {
    const at = { now: 0, ready: true, needsKeyframe: false };
    const sent: { id: number; timestamp: number; keyFrame: boolean; }[] = [];
    const pacer = new FramePacer<{ id: number; timestamp: number; close: () => void; }>({
        ready: () => at.ready,
        needsKeyframe: () => at.needsKeyframe,
        encode: (frame, timestamp, keyFrame) => void sent.push({ id: frame.id, timestamp, keyFrame }),
        now: () => at.now
    });
    const frame = (id: number, timestamp: number) => ({ id, timestamp, close: vi.fn() });
    const pass = (ms: number) => {
        for (let left = ms; left > 0; left -= REPEAT_MS) {
            at.now += REPEAT_MS;
            pacer.tick();
        }
    };
    return { at, sent, pacer, frame, pass };
}

describe("the codec", () => {
    it("asks for an H.264 level that holds the picture", () => {
        expect(codecsFor(1920, 1080)).toEqual(["avc1.42E028", "vp8"]);
        expect(codecsFor(1920, 1200)).toEqual(["avc1.42E032", "vp8"]);
    });
});

describe("a still screen", () => {
    it("sends the kept picture as a keyframe when one is needed", () => {
        const h = pacing();
        h.pacer.frame(h.frame(1, 1000));
        h.pass(REPEAT_MS);
        expect(h.sent).toHaveLength(1);
        h.at.needsKeyframe = true;
        h.pass(REPEAT_MS);
        expect(h.sent[1]).toMatchObject({ id: 1, keyFrame: true });
        expect(h.sent[1]!.timestamp).toBeGreaterThan(h.sent[0]!.timestamp);
    });

    it("sends a picture that was skipped once there is room for it", () => {
        const h = pacing();
        h.pacer.frame(h.frame(1, 1000));
        h.at.ready = false;
        h.pacer.frame(h.frame(2, 2000));
        h.pass(REPEAT_MS * 2);
        expect(h.sent.map(({ id }) => id)).toEqual([1]);
        h.at.ready = true;
        h.pass(REPEAT_MS);
        expect(h.sent.map(({ id }) => id)).toEqual([1, 2]);
    });

    it("sends a keyframe by the clock, not by how many frames came", () => {
        const h = pacing();
        h.pacer.frame(h.frame(1, 1000));
        h.pass(KEYFRAME_MS - REPEAT_MS);
        expect(h.sent).toHaveLength(1);
        h.pass(REPEAT_MS);
        expect(h.sent.at(-1)).toMatchObject({ id: 1, keyFrame: true });
    });

    it("never sends time that goes back, and closes what it held", () => {
        const h = pacing();
        const first = h.frame(1, 1000);
        const second = h.frame(2, 1001);
        h.pacer.frame(first);
        h.at.needsKeyframe = true;
        h.pass(REPEAT_MS);
        h.pacer.frame(second);
        expect(h.sent[2]!.timestamp).toBeGreaterThan(h.sent[1]!.timestamp);
        expect(first.close).toHaveBeenCalledOnce();
        h.pacer.close();
        expect(second.close).toHaveBeenCalledOnce();
        h.pass(REPEAT_MS);
        expect(h.sent).toHaveLength(3);
    });
});
