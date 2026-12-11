/**
 * A shared screen that puts itself back together.
 *
 * The outage: a sharer reconnected, the client republished the screen, the
 * server refused a layer of it, and viewers saw nothing until the sharer
 * stopped and shared again by hand. The sharer now republishes on a bounded
 * backoff; a viewer whose subscription never decodes a frame takes it again a
 * few times and only then says so. A still document - frames that stopped
 * after they started - is never judged, because nothing is wrong with it. A
 * stuck picture is: frames still arriving and none decoded (BUG-0352).
 */

import { describe, expect, it } from "vitest";
import {
    SHARE_REPUBLISH_DELAYS_MS,
    SHARE_RESUBSCRIBE_TRIES,
    SHARE_STALL_MS,
    republishAfterReconnect,
    republishDelay,
    watchShare,
    SHARE_UNSENT_MS,
    shareCountsFrom,
    shareHealth,
    watchSend,
    SHARE_SLOW_CAPTURE_FPS,
    type ShareWatch
} from "@/app/(app)/chat/call-share-heal";

describe("republishing a shared screen", () => {
    it("leaves a share a resume kept alone and replaces one a full reconnect republished", () => {
        expect(republishAfterReconnect("TR_screen", "TR_screen")).toBe(false);
        expect(republishAfterReconnect("TR_screen", "TR_again")).toBe(true);
        expect(republishAfterReconnect("TR_screen", undefined)).toBe(true);
        expect(republishAfterReconnect(null, "TR_again")).toBe(true);
        expect(republishAfterReconnect(undefined, "TR_screen")).toBe(true);
    });

    it("waits longer each try and stops once the tries are spent", () => {
        const waits = SHARE_REPUBLISH_DELAYS_MS.map((_, attempt) => republishDelay(attempt));
        expect(waits).toEqual([...SHARE_REPUBLISH_DELAYS_MS]);
        for (let i = 1; i < waits.length; i += 1) {
            expect(waits[i]!).toBeGreaterThan(waits[i - 1]!);
        }
        expect(republishDelay(SHARE_REPUBLISH_DELAYS_MS.length)).toBeNull();
    });

    it("refuses an attempt that is not a count", () => {
        expect(republishDelay(-1)).toBeNull();
        expect(republishDelay(0.5)).toBeNull();
    });
});

/** Feed one sid a run of readings, returning every verdict and the last watch. */
function run(
    readings: readonly { frames: number | undefined; received?: number; at: number }[],
    sid = "TR_1"
) {
    let watch: ShareWatch | undefined;
    const verdicts: string[] = [];
    for (const reading of readings) {
        const step = watchShare(watch, { sid, ...reading });
        watch = step.watch;
        verdicts.push(step.verdict);
    }
    return { watch: watch!, verdicts };
}

describe("a viewer watching a shared screen", () => {
    it("leaves a screen that is delivering alone", () => {
        const { verdicts } = run([
            { frames: 0, at: 0 },
            { frames: 30, at: 2_500 },
            { frames: 60, at: 5_000 },
            { frames: 90, at: 7_500 }
        ]);
        expect(verdicts.every((verdict) => verdict === "wait")).toBe(true);
    });

    it("never judges a still screen - frames that stopped after they started", () => {
        const readings = [
            { frames: 0, at: 0 },
            { frames: 4, at: 2_500 }
        ];
        for (let at = 5_000; at <= 120_000; at += 2_500) readings.push({ frames: 4, at });
        expect(run(readings).verdicts.every((verdict) => verdict === "wait")).toBe(true);
    });

    it("takes a screen again when it has decoded nothing for the stall time", () => {
        const { verdicts, watch } = run([
            { frames: undefined, at: 0 },
            { frames: 0, at: SHARE_STALL_MS - 1 },
            { frames: 0, at: SHARE_STALL_MS }
        ]);
        expect(verdicts).toEqual(["wait", "wait", "resubscribe"]);
        expect(watch.tries).toBe(1);
    });

    it("waits longer after each try, then says so once, and only once", () => {
        let watch: ShareWatch | undefined;
        const verdicts: string[] = [];
        for (let at = 0; at <= 200_000; at += 2_500) {
            const step = watchShare(watch, { sid: "TR_1", frames: 0, at });
            watch = step.watch;
            if (step.verdict !== "wait") verdicts.push(`${step.verdict}@${at}`);
        }
        const tries = verdicts.filter((verdict) => verdict.startsWith("resubscribe"));
        expect(tries).toHaveLength(SHARE_RESUBSCRIBE_TRIES);
        expect(verdicts.filter((verdict) => verdict.startsWith("give-up"))).toHaveLength(1);
        const times = tries.map((verdict) => Number(verdict.split("@")[1]));
        for (let i = 1; i < times.length; i += 1) {
            expect(times[i]! - times[i - 1]!).toBeGreaterThan(times[0]!);
        }
    });

    it("counts a mended screen as mended, with its tries back", () => {
        const { watch, verdicts } = run([
            { frames: 0, at: 0 },
            { frames: 0, at: SHARE_STALL_MS },
            { frames: 12, at: SHARE_STALL_MS + 2_500 }
        ]);
        expect(verdicts).toEqual(["wait", "resubscribe", "wait"]);
        expect(watch).toMatchObject({ decoded: true, tries: 0, gaveUp: false });
    });

    it("times a new receiver from its own start", () => {
        // Decoding, then a resubscription hands over a receiver at zero.
        const { watch, verdicts } = run([
            { frames: 50, at: 0 },
            { frames: 0, at: 2_500 },
            { frames: 0, at: 2_500 + SHARE_STALL_MS - 1 }
        ]);
        expect(verdicts).toEqual(["wait", "wait", "wait"]);
        expect(watch).toMatchObject({ decoded: false, since: 2_500 });
    });

    it("starts over for a new publication", () => {
        const first = run([
            { frames: 0, at: 0 },
            { frames: 0, at: SHARE_STALL_MS }
        ]).watch;
        const step = watchShare(first, { sid: "TR_2", frames: 0, at: SHARE_STALL_MS + 1 });
        expect(step.verdict).toBe("wait");
        expect(step.watch).toMatchObject({ sid: "TR_2", tries: 0 });
    });
});

/** A picture that decoded 30 frames and then stuck there while frames kept
 *  arriving, read every 2.5 s up to `until`. */
function stuck(until: number) {
    const readings: { frames: number; received: number; at: number }[] = [
        { frames: 0, received: 0, at: 0 },
        { frames: 30, received: 30, at: 2_500 }
    ];
    for (let at = 5_000; at <= until; at += 2_500) readings.push({ frames: 30, received: 30 + at / 250, at });
    return readings;
}

describe("a viewer whose picture sticks mid-stream (BUG-0352)", () => {
    it("takes the screen again once frames have arrived undecoded for a stall", () => {
        const { verdicts, watch } = run(stuck(10_000));
        // Stuck from 5 s; judged one stall later.
        expect(verdicts).toEqual(["wait", "wait", "wait", "wait", "resubscribe"]);
        expect(watch.tries).toBe(1);
        expect(watch.stuckSince).toBeNull();
    });

    it("waits longer each try and gives up after the budget", () => {
        const { verdicts, watch } = run(stuck(200_000));
        const at = (verdict: string) =>
            verdicts.flatMap((v, index) => (v === verdict ? [index] : []));
        const resubscribes = at("resubscribe");
        expect(resubscribes).toHaveLength(SHARE_RESUBSCRIBE_TRIES);
        expect(at("give-up")).toHaveLength(1);
        const gaps = resubscribes.slice(1).map((index, n) => index - (resubscribes[n] ?? 0));
        expect(gaps[1]).toBeGreaterThan(gaps[0] ?? 0);
        expect(watch.gaveUp).toBe(true);
    });

    it("leaves a still document alone - nothing arriving is not a stuck picture", () => {
        const readings = [
            { frames: 0, received: 0, at: 0 },
            { frames: 30, received: 30, at: 2_500 }
        ];
        for (let at = 5_000; at <= 120_000; at += 2_500) readings.push({ frames: 30, received: 30, at });
        expect(run(readings).verdicts.every((verdict) => verdict === "wait")).toBe(true);
    });

    it("keeps the old behavior when the receiver does not report whole frames", () => {
        const readings = stuck(120_000).map(({ frames, at }) => ({ frames, at }));
        expect(run(readings).verdicts.every((verdict) => verdict === "wait")).toBe(true);
    });

    it("forgets the stall and the tries once a frame decodes again", () => {
        const readings: { frames: number; received: number; at: number }[] = stuck(10_000);
        readings.push({ frames: 31, received: 80, at: 12_500 });
        const { verdicts, watch } = run(readings);
        expect(verdicts.at(-1)).toBe("wait");
        expect(watch.tries).toBe(0);
        expect(watch.stuckSince).toBeNull();
    });

    it("judges the new receiver after a resubscription on its first frame", () => {
        const readings: { frames: number; received: number; at: number }[] = stuck(10_000);
        readings.push({ frames: 0, received: 0, at: 12_500 });
        readings.push({ frames: 0, received: 0, at: 12_500 + SHARE_STALL_MS * 2 });
        const { verdicts, watch } = run(readings);
        expect(verdicts.at(-2)).toBe("wait");
        expect(verdicts.at(-1)).toBe("resubscribe");
        expect(watch.decoded).toBe(false);
        expect(watch.tries).toBe(2);
    });
});

describe("the sharer's share health", () => {
    const sample = (captured: number, sent: number, at: number) => ({ captured, sent, at });

    it("reports the captured and sent rates of a healthy share", () => {
        const health = shareHealth(sample(0, 0, 0), sample(450, 450, 15_000), "window");
        expect(health).toEqual({ capturedFps: 30, sentFps: 30, trouble: null });
    });

    it("flags frames captured and none sent", () => {
        expect(shareHealth(sample(0, 10, 0), sample(450, 10, 15_000), "monitor")?.trouble).toBe("unsent");
    });

    it("flags a window captured too slowly to carry a game, and not a screen", () => {
        const slow = (SHARE_SLOW_CAPTURE_FPS - 5) * 15;
        expect(shareHealth(sample(0, 0, 0), sample(slow, slow, 15_000), "window")?.trouble).toBe("slow-capture");
        expect(shareHealth(sample(0, 0, 0), sample(slow, slow, 15_000), "monitor")?.trouble).toBeNull();
        // A still window that captures nothing is not slow, only still.
        expect(shareHealth(sample(10, 10, 0), sample(10, 10, 15_000), "window")?.trouble).toBeNull();
    });

    it("does not compare readings of different captures or with no time between them", () => {
        expect(shareHealth(sample(500, 500, 0), sample(20, 20, 15_000), "window")).toBeNull();
        expect(shareHealth(sample(0, 0, 5), sample(9, 9, 5), "window")).toBeNull();
    });

    it("reads what limits the sender from its report", () => {
        const counts = shareCountsFrom([
            { type: "media-source", kind: "video", frames: 90, width: 2560 },
            { type: "outbound-rtp", kind: "video", framesSent: 40, qualityLimitationReason: "bandwidth" },
            { type: "outbound-rtp", kind: "video", framesSent: 50, qualityLimitationReason: "none" }
        ]);
        expect(counts).toEqual({ captured: 90, sent: 90, width: 2560, limitation: "bandwidth" });
    });
});

describe("a share captured and never sent (the blank first share)", () => {
    const report = (captured: number, sent: number) => [
        { type: "media-source", kind: "video", frames: captured, width: 1920 },
        { type: "outbound-rtp", kind: "video", framesSent: sent },
        { type: "outbound-rtp", kind: "video", framesSent: 0 },
        { type: "media-source", kind: "audio" }
    ];

    it("reads what was captured and what went out on any copy", () => {
        expect(shareCountsFrom(report(120, 30))).toEqual({ captured: 120, sent: 30, width: 1920 });
        expect(shareCountsFrom([{ type: "outbound-rtp", kind: "video", framesSent: 3 }])).toBeNull();
        expect(shareCountsFrom(undefined)).toBeNull();
    });

    it("puts the share up again once it has been capturing with nothing sent", () => {
        let step = watchSend(undefined, { sid: "TR_1", captured: 10, sent: 0, at: 0 });
        step = watchSend(step.watch, { sid: "TR_1", captured: 40, sent: 0, at: 2_000 });
        expect(step.republish).toBe(false);
        step = watchSend(step.watch, { sid: "TR_1", captured: 90, sent: 0, at: 2_000 + SHARE_UNSENT_MS });
        expect(step.republish).toBe(true);
        expect(step.watch.tries).toBe(1);
        // The same reading again does not ask twice.
        expect(watchSend(step.watch, { sid: "TR_1", captured: 95, sent: 0, at: 9_000 }).republish).toBe(false);
    });

    it("leaves a share alone once a single frame has gone out", () => {
        let step = watchSend(undefined, { sid: "TR_1", captured: 10, sent: 0, at: 0 });
        step = watchSend(step.watch, { sid: "TR_1", captured: 40, sent: 1, at: 1_000 });
        step = watchSend(step.watch, { sid: "TR_1", captured: 900, sent: 1, at: 60_000 });
        expect(step.republish).toBe(false);
    });

    it("does not judge a capture that is not moving - a paused window sends nothing either", () => {
        let step = watchSend(undefined, { sid: "TR_1", captured: 10, sent: 0, at: 0 });
        step = watchSend(step.watch, { sid: "TR_1", captured: 10, sent: 0, at: 60_000 });
        expect(step.republish).toBe(false);
    });

    it("stops after the republish budget, carried across publications", () => {
        let step = watchSend(undefined, { sid: "TR_0", captured: 0, sent: 0, at: 0 });
        let asked = 0;
        for (let round = 0; round < 10; round += 1) {
            const sid = `TR_${asked}`;
            const base = round * 100_000;
            step = watchSend(step.watch, { sid, captured: 1, sent: 0, at: base });
            step = watchSend(step.watch, { sid, captured: 5, sent: 0, at: base + 1 });
            step = watchSend(step.watch, { sid, captured: 9, sent: 0, at: base + 1 + SHARE_UNSENT_MS });
            if (step.republish) asked += 1;
        }
        expect(asked).toBe(SHARE_REPUBLISH_DELAYS_MS.length);
    });
});
