/**
 * How much picture a call sends.
 *
 * Three things are asserted here and each of them is a bug that shipped once.
 *
 * The first is that every size asked of a camera is `ideal`. An exact width a
 * webcam cannot meet is an `OverconstrainedError`, and a quality setting that
 * can leave somebody with no picture at all is worse than no setting.
 *
 * The second is that the bits and the pixels move together. A rung that raised
 * the resolution and left the allowance behind would send a bigger, softer
 * picture than the rung below it - the setting appearing to do the opposite of
 * what it says.
 *
 * The third is the shape of the automatic walk. It asks for the best rung there
 * is and comes down only on evidence - the encoder naming what is holding it
 * back, or the frames plainly not arriving - then climbs again after a run of
 * clean readings, and takes longer to climb back into a rung that
 * has already failed once. Symmetrical hysteresis is how a call oscillates
 * between two qualities for an hour instead of settling.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.stubGlobal("window", {
    localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key)
    },
    dispatchEvent: () => true
});

const quality = await import("@/app/(app)/chat/call-quality");

const {
    CAMERA_LADDER,
    HEALTHY_TO_CLIMB,
    HEALTHY_TO_RETRY,
    LEVELS,
    SCREEN_LADDER,
    TROUBLE_TO_DROP,
    cameraConstraints,
    cameraQuality,
    driftAuto,
    encodingFor,
    levelOf,
    screenConstraints,
    screenIsMotion,
    screenQuality,
    senderHealthFrom,
    setCameraQuality,
    setScreenQuality,
    shift,
    startAuto
} = quality;

beforeEach(() => {
    store.clear();
});

describe("the setting", () => {
    it("lets the connection decide for somebody who has never touched it", () => {
        expect(cameraQuality()).toBe("auto");
        expect(screenQuality()).toBe("auto");
    });

    it("remembers each rung, on each ladder, without the two crossing", () => {
        setCameraQuality("max");
        setScreenQuality("low");
        expect(cameraQuality()).toBe("max");
        expect(screenQuality()).toBe("low");
    });

    it("stores nothing for the default, so it is not a value to migrate later", () => {
        setCameraQuality("high");
        setCameraQuality("auto");
        expect(store.size).toBe(0);
    });

    it("treats anything else as unset", () => {
        // Local storage belongs to whoever owns the browser, and a width chosen
        // by editing it is a width nobody wrote.
        store.set("polaris.call.quality.camera", "4k-please");
        expect(cameraQuality()).toBe("auto");
    });
});

describe("what the camera is asked for", () => {
    it("asks for every size as a preference, never as a requirement", () => {
        for (const level of LEVELS) {
            const want = cameraConstraints(level);
            // The failure this prevents: a laptop camera that tops out at 720p
            // being handed an exact 1080p, refusing, and the call carrying no
            // picture at all rather than a smaller one.
            expect(want.width).toEqual({ ideal: CAMERA_LADDER.rungs[level].width });
            expect(want.frameRate).toEqual({ ideal: CAMERA_LADDER.rungs[level].frameRate });
        }
    });

    it("names one edge, so a camera of any shape keeps it rather than being cropped", () => {
        // Both edges named a shape as well as a size: a 4:3 webcam lost its top
        // and bottom, and a phone held upright sent a strip across its middle.
        for (const level of LEVELS) expect(cameraConstraints(level).height).toBeUndefined();
    });

    it("puts the long edge up the picture of a camera held upright", () => {
        const upright = cameraConstraints("low", undefined, { width: 720, height: 1280 });
        expect(upright.height).toEqual({ ideal: CAMERA_LADDER.rungs.low.width });
        expect(upright.width).toBeUndefined();
        const wide = cameraConstraints("low", undefined, { width: 1280, height: 720 });
        expect(wide.width).toEqual({ ideal: CAMERA_LADDER.rungs.low.width });
        expect(wide.height).toBeUndefined();
    });

    it("names a chosen device exactly, because opening a different one is worse", () => {
        expect(cameraConstraints("high", "cam-2").deviceId).toEqual({ exact: "cam-2" });
    });

    it("leaves the device out when nobody has picked one", () => {
        expect(cameraConstraints("high").deviceId).toBeUndefined();
    });

    it("asks for a real size at the bottom of the ladder", () => {
        // The rung that exists for a call on tethered data still has to be a
        // picture. A zero here would be a black tile that costs bandwidth.
        expect(CAMERA_LADDER.rungs.low.width).toBeGreaterThan(0);
    });
});

describe("what a screen is asked for", () => {
    it("names no size at all on the top rung", () => {
        // "The display's own resolution" is expressed by asking for nothing.
        // Naming one on Safari caps the capture far below what was asked for,
        // so the top rung would come out smaller than the one beneath it.
        const want = screenConstraints("max");
        expect(want.width).toBeUndefined();
        expect(want.height).toBeUndefined();
        expect(want.frameRate).toEqual({ ideal: 60 });
    });

    it("sends a 4K screen whole and scales a larger one to 4K's worth of pixels in its own shape", () => {
        // A 7680x2160 super-ultrawide at full size froze the sharer's machine
        // and reached nobody (BUG-0026).
        expect(quality.screenFit({ width: 3840, height: 2160 })).toEqual({});
        expect(quality.screenFit({ width: 5120, height: 1440 })).toEqual({});
        const fit = quality.screenFit({ width: 7680, height: 2160 });
        const width = (fit.width as { max: number }).max;
        const height = (fit.height as { max: number }).max;
        expect(width * height).toBeLessThanOrEqual(quality.SCREEN_MAX_PIXELS);
        expect(width * height).toBeGreaterThan(quality.SCREEN_MAX_PIXELS * 0.99);
        expect(width / height).toBeCloseTo(7680 / 2160, 2);
    });

    it("keeps an open oversized screen within the bound when the quality changes", () => {
        // Replacing the open track's constraints with none would put it back
        // to full size.
        const want = screenConstraints(
            "max",
            { width: 5430, height: 1527 },
            { width: 7680, height: 2160 }
        );
        expect(want).toEqual({
            ...quality.screenFit({ width: 7680, height: 2160 }),
            frameRate: { ideal: 60 }
        });
        expect(
            screenConstraints("max", { width: 3840, height: 2160 }, { width: 3840, height: 2160 })
                .width
        ).toBeUndefined();
    });

    it("caps the size on every rung below the source", () => {
        for (const level of ["low", "medium"] as const) {
            expect(screenConstraints(level).width).toEqual({
                ideal: SCREEN_LADDER.rungs[level].width
            });
            // One edge: an ultrawide or a monitor turned upright keeps its shape.
            expect(screenConstraints(level).height).toBeUndefined();
        }
        const upright = screenConstraints("low", { width: 1080, height: 1920 });
        expect(upright.height).toEqual({ ideal: SCREEN_LADDER.rungs.low.width });
        expect(upright.width).toBeUndefined();
    });

    it("calls the fast rungs motion and the slow ones detail", () => {
        // Which of the two a screen is decides what the encoder gives up first,
        // and the framerate is exactly what somebody was choosing between:
        // nobody asks for five frames a second to watch a video on.
        expect(screenIsMotion("low")).toBe(false);
        expect(screenIsMotion("medium")).toBe(false);
        expect(screenIsMotion("high")).toBe(true);
        expect(screenIsMotion("max")).toBe(true);
    });
});

describe("the ladders themselves", () => {
    it("never gives a bigger picture a smaller allowance", () => {
        for (const ladder of [CAMERA_LADDER, SCREEN_LADDER]) {
            const bitrates = LEVELS.map((level) => ladder.rungs[level].maxBitrate);
            const climbing = [...bitrates].sort((a, b) => a - b);
            expect(bitrates).toEqual(climbing);
        }
    });

    it("hands the encoder the framerate of the rung it is on", () => {
        // The pair has to come from one place. Read separately they drifted: a
        // 5 fps capture with a 30 fps allowance spends the whole budget waiting
        // for frames that never arrive.
        for (const level of LEVELS) {
            expect(encodingFor(SCREEN_LADDER, level)).toEqual({
                maxBitrate: SCREEN_LADDER.rungs[level].maxBitrate,
                maxFramerate: SCREEN_LADDER.rungs[level].frameRate
            });
        }
    });

    it("lets the automatic walk reach the top rung", () => {
        // The whole point of reading the encoder rather than guessing: ask for
        // the best there is and listen for a complaint, rather than settling for
        // the middle and never finding out what the line could have carried.
        expect(CAMERA_LADDER.ceiling).toBe("max");
    });

    it("opens a shared screen at its own size at 30 fps, with 60 fps still on offer", () => {
        // BUG-0332: a 1080p ceiling sent every larger monitor's text scaled down.
        // BUG-0161: the cost was the frame rate and the encoder count, so sixty
        // frames stays a choice rather than where automatic starts.
        expect(SCREEN_LADDER.ceiling).toBe("high");
        expect(SCREEN_LADDER.rungs.high.width).toBeUndefined();
        expect(SCREEN_LADDER.rungs.high.height).toBeUndefined();
        expect(SCREEN_LADDER.rungs.high.frameRate).toBe(30);
        expect(SCREEN_LADDER.rungs.high.detailKey).toBe("callQuality.fullSize30");
        expect(SCREEN_LADDER.rungs.max.frameRate).toBe(60);
        expect(startAuto(SCREEN_LADDER).level).toBe("high");
        // Names no size, so the capture is the display's own...
        expect(screenConstraints("high")).toEqual({ frameRate: { ideal: 30 } });
        // ...kept within 4K's worth of pixels once the display is known.
        expect(screenConstraints("high", null, { width: 7680, height: 2160 }).width).toEqual({
            max: 5430
        });
        // Coming down a rung is 1080p, never a softer picture at the same size.
        expect(SCREEN_LADDER.rungs.medium).toMatchObject({ width: 1920, height: 1080 });
        expect(quality.SCREEN_MOTION_LADDER.rungs.medium).toMatchObject({
            width: 1920,
            frameRate: 30
        });
    });
});

describe("which rung is in force", () => {
    it("is the one chosen, when one was", () => {
        expect(levelOf("low", "high")).toBe("low");
    });

    it("is the connection's answer under automatic", () => {
        expect(levelOf("auto", "medium")).toBe("medium");
    });

    // The data saver used to clamp every call to the middle rung, which is how a
    // sharer on a backup line with room to spare could not raise a page of text
    // above 1080p at 15 fps however far they moved the bar.
    it("is never clamped by the data saver - a picked rung is what is sent", () => {
        expect(levelOf("max", "low")).toBe("max");
        expect(levelOf("auto", "max")).toBe("max");
    });
});

describe("the automatic walk on a backup line (data saver)", () => {
    const screen = () => startAuto(SCREEN_LADDER);
    const calm = { connection: "excellent", limitation: "none" } as const;

    it("stays at the top while the line has room", () => {
        let state = screen();
        for (let read = 0; read < 20; read += 1) {
            state = driftAuto(
                state,
                { ...calm, rtt: 0.05, available: 30_000_000 },
                SCREEN_LADDER,
                true
            );
        }
        expect(state.level).toBe("high");
    });

    it("comes down when the line starts to queue, and only then", () => {
        const queued = { ...calm, rtt: quality.SAVER_QUEUED_RTT_S };
        // Sustained, as any trouble has to be before it costs a rung.
        const walk = (saver: boolean) => {
            let state = screen();
            // A queueing line weighs one, as a poor one does.
            for (let reading = 0; reading < TROUBLE_TO_DROP; reading += 1)
                state = driftAuto(state, queued, SCREEN_LADDER, saver);
            return state.level;
        };
        expect(walk(true)).toBe("medium");
        // The same round trip without the saver is a far line, not a full one.
        expect(walk(false)).toBe("high");
    });

    it("climbs back only once the estimate says the bigger rung fits", () => {
        const low = { level: "medium" as const, healthy: HEALTHY_TO_CLIMB - 1 };
        const thin = { ...calm, available: SCREEN_LADDER.rungs.high.maxBitrate * 0.3 };
        expect(driftAuto(low, thin, SCREEN_LADDER, true).level).toBe("medium");
        const wide = { ...calm, available: SCREEN_LADDER.rungs.high.maxBitrate };
        expect(driftAuto(low, wide, SCREEN_LADDER, true).level).toBe("high");
        // No estimate is no evidence, and no evidence is not a cap.
        expect(driftAuto(low, calm, SCREEN_LADDER, true).level).toBe("high");
        // Without the saver the estimate is not consulted at all.
        expect(driftAuto(low, thin, SCREEN_LADDER, false).level).toBe("high");
    });
});

describe("how a shared screen is tuned", () => {
    it("hints by framerate, and keeps a document's size, giving up frames instead", () => {
        // BUG-0036: a motion share gave up size first and reached a viewer at 540p.
        // BUG-0407: but held to every pixel, the top rung froze on anything moving,
        // so it is balanced: never framerate-first, never size-locked.
        expect(quality.screenTuning("max", false)).toEqual({
            hint: "motion",
            preference: "balanced"
        });
        expect(quality.screenTuning("high", false).preference).not.toBe("maintain-framerate");
        expect(quality.screenTuning("medium", false)).toEqual({
            hint: "detail",
            preference: "maintain-resolution"
        });
    });

    it("is held sharp once auto has brought it down", () => {
        expect(quality.screenTuning("high", true)).toEqual({
            hint: "detail",
            preference: "maintain-resolution"
        });
    });
});

describe("a shared game that freezes", () => {
    // Counts in the shape of a real sender's report: one capture, two copies.
    const report = (captured: number, top: number, small: number, topActive = true) => [
        { id: "MS1", type: "media-source", kind: "video", frames: captured },
        {
            id: "OT1",
            type: "outbound-rtp",
            kind: "video",
            framesEncoded: top,
            frameWidth: 2560,
            active: topActive
        },
        { id: "OT2", type: "outbound-rtp", kind: "video", framesEncoded: small, frameWidth: 1280 },
        { id: "OA1", type: "outbound-rtp", kind: "audio" }
    ];

    it("is tuned for motion once seen moving: frames kept, size given up", () => {
        // BUG-0161: held at full size, a game was sent at 1.9 fps from 60.
        expect(quality.screenTuning("max", false, true)).toEqual({
            hint: "motion",
            preference: "maintain-framerate"
        });
        expect(quality.screenTuning("high", true, true).preference).toBe("maintain-framerate");
    });

    it("reads the captured frames and the copies being sent", () => {
        const frames = quality.screenFramesFrom(report(600, 20, 150, false), 1_000);
        expect(frames?.captured).toBe(600);
        expect([...(frames?.encoded.keys() ?? [])]).toEqual(["OT2"]);
        expect(
            quality.screenFramesFrom([{ type: "outbound-rtp", id: "x", framesEncoded: 1 }], 0)
        ).toBeNull();
        expect(quality.screenFramesFrom(undefined, 0)).toBeNull();
    });

    it("calls a share starved when its largest copy encodes a sliver of what is captured", () => {
        // Measured in headless Chrome: a high-motion 1440p60 source at 12 Mbps.
        const before = quality.screenFramesFrom(report(0, 0, 0), 0);
        const game = quality.screenFramesFrom(report(120, 4, 30), 2_000);
        expect(quality.screenStarved(before, game)).toBe(true);
    });

    it("leaves a still page alone, however few frames it sends", () => {
        const before = quality.screenFramesFrom(report(0, 0, 0), 0);
        // A page of text at full size encoded 0.69 of its frames under load.
        expect(
            quality.screenStarved(before, quality.screenFramesFrom(report(120, 83, 30), 2_000))
        ).toBe(false);
        // Nothing moving: next to nothing captured, so nothing to judge.
        expect(
            quality.screenStarved(before, quality.screenFramesFrom(report(8, 0, 0), 2_000))
        ).toBe(false);
    });

    it("needs two readings a second apart, and judges only copies seen in both", () => {
        const before = quality.screenFramesFrom(report(0, 0, 0), 0);
        expect(quality.screenStarved(null, before)).toBe(false);
        expect(quality.screenStarved(before, quality.screenFramesFrom(report(30, 0, 0), 500))).toBe(
            false
        );
        const renamed = quality.screenFramesFrom(
            [
                { id: "MS1", type: "media-source", kind: "video", frames: 120 },
                {
                    id: "OT9",
                    type: "outbound-rtp",
                    kind: "video",
                    framesEncoded: 0,
                    frameWidth: 2560
                }
            ],
            2_000
        );
        expect(quality.screenStarved(before, renamed)).toBe(false);
    });
});

describe("a shared screen the sender's line cannot carry (BUG-0406)", () => {
    // A relayed remote sharer: 1440p top copy at 8 Mbps, the encoder naming the
    // bandwidth, and about a frame a second getting out of a window in use.
    const report = (captured: number, top: number, reason = "bandwidth") => [
        { id: "MS1", type: "media-source", kind: "video", frames: captured },
        {
            id: "OT1",
            type: "outbound-rtp",
            kind: "video",
            framesEncoded: top,
            frameWidth: 2560,
            qualityLimitationReason: reason
        },
        { id: "OT2", type: "outbound-rtp", kind: "video", framesEncoded: top * 3, frameWidth: 1280 }
    ];
    const at = (rows: ReturnType<typeof report>, ms: number) => quality.screenFramesFrom(rows, ms);
    const walk = (level: "high" | "medium" | "low", health: Parameters<typeof driftAuto>[1]) =>
        driftAuto(startAuto(SCREEN_LADDER), health, SCREEN_LADDER).level === level;

    it("is caught at a handful of captured frames, below the game check", () => {
        const before = at(report(0, 0), 0);
        const slow = at(report(24, 2), 4_000);
        expect(quality.screenStarved(before, slow)).toBe(false);
        expect(quality.screenLineStarved(before, slow)).toBe(true);
    });

    it("leaves a still page alone, and a share that is not limited by bandwidth", () => {
        const before = at(report(0, 0), 0);
        expect(quality.screenLineStarved(before, at(report(4, 0), 4_000))).toBe(false);
        expect(quality.screenLineStarved(before, at(report(24, 2, "none"), 4_000))).toBe(false);
        expect(quality.screenLineStarved(before, at(report(24, 2, "cpu"), 4_000))).toBe(false);
        // Keeping up with what is captured is not starving.
        expect(quality.screenLineStarved(before, at(report(24, 20), 4_000))).toBe(false);
        expect(quality.screenLineStarved(null, at(report(24, 2), 4_000))).toBe(false);
        expect(quality.screenLineStarved(before, at(report(24, 2), 500))).toBe(false);
    });

    it("is trouble on the line that takes a rung off in two readings", () => {
        const stalled = { connection: "excellent", limitation: "bandwidth", stalled: true };
        expect(quality.troubleOf(stalled, SCREEN_LADDER, "high", false)).toBe("line");
        const one = driftAuto(startAuto(SCREEN_LADDER), stalled, SCREEN_LADDER);
        expect(one.level).toBe("high");
        const two = driftAuto(one, stalled, SCREEN_LADDER);
        expect(two.level).toBe("medium");
        expect(two.blockedBy).toBe("line");
        // The line is retried within a minute, not the encoder's eight readings.
        expect(two.blocked).toBe("high");
    });

    it("never takes a still page down: bandwidth limitation alone is not trouble", () => {
        const still = { connection: "excellent", limitation: "bandwidth" };
        expect(walk("high", still)).toBe(true);
        expect(quality.troubleOf(still, SCREEN_LADDER, "high", false)).toBeUndefined();
    });

    it("stops at the line's floor", () => {
        let state = { level: "low" as const, healthy: 0 };
        for (let i = 0; i < 4; i += 1)
            state = driftAuto(
                state,
                { connection: "good", stalled: true },
                SCREEN_LADDER
            ) as typeof state;
        expect(state.level).toBe("low");
    });
});

describe("what the transport says about the uplink", () => {
    it("reads the pair the transport names", () => {
        const uplink = quality.uplinkFrom([
            { type: "transport", selectedCandidatePairId: "b" },
            {
                type: "candidate-pair",
                id: "a",
                nominated: true,
                state: "succeeded",
                currentRoundTripTime: 1
            },
            {
                type: "candidate-pair",
                id: "b",
                currentRoundTripTime: 0.04,
                availableOutgoingBitrate: 8e6
            }
        ]);
        expect(uplink).toEqual({ rtt: 0.04, available: 8e6 });
    });

    it("falls back to a nominated pair that succeeded", () => {
        expect(
            quality.uplinkFrom([
                {
                    type: "candidate-pair",
                    id: "a",
                    nominated: true,
                    state: "succeeded",
                    currentRoundTripTime: 0.1
                }
            ])
        ).toEqual({ rtt: 0.1 });
    });

    it("says nothing when there is no pair, or no report", () => {
        expect(quality.uplinkFrom([{ type: "outbound-rtp" }])).toEqual({});
        expect(quality.uplinkFrom(undefined)).toEqual({});
    });

    it("rides along on the sender's reading", () => {
        expect(senderHealthFrom([], "good", false, { rtt: 0.2 })).toEqual({
            connection: "good",
            rtt: 0.2
        });
    });
});

describe("the automatic walk", () => {
    const camera = () => startAuto(CAMERA_LADDER);
    /** A reading with nothing wrong in it. */
    const clean = { connection: "excellent", limitation: "none", fps: 30 };
    /** The same reading, as many times in a row as it takes to drop a rung. */
    const sustained = (
        state: ReturnType<typeof startAuto>,
        health: Parameters<typeof driftAuto>[1],
        ladder = CAMERA_LADDER
    ) => {
        let after = state;
        const trouble = quality.troubleOf(health, ladder, after.level, false) ?? "line";
        const readings = Math.ceil(TROUBLE_TO_DROP / quality.troubleWeight(health, trouble));
        for (let reading = 0; reading < readings; reading += 1)
            after = driftAuto(after, health, ladder);
        return after;
    };

    it("starts at the very top", () => {
        // Greedy on purpose. A line is presumed fine until it says otherwise -
        // starting cautiously and working up means every call opens soft, and
        // most calls are short enough that it never gets there.
        expect(camera().level).toBe("max");
    });

    it("stays at the top through one bad reading, and drops once it is sustained", () => {
        // A single wobble is not a call that lags. A poor line for a minute and
        // a half in a row is (BUG-0264).
        let state = camera();
        for (let reading = 1; reading < TROUBLE_TO_DROP; reading += 1) {
            state = driftAuto(state, { connection: "poor" }, CAMERA_LADDER);
            expect(state.level).toBe("max");
        }
        expect(sustained(camera(), { connection: "poor" }).level).toBe("high");
    });

    it("treats a lost connection the same way", () => {
        expect(sustained(camera(), { connection: "lost" }).level).toBe("high");
    });

    it("keeps a shared screen at its opening rung while the line is still being measured", () => {
        // The encoder says it is short of bandwidth for the first seconds of
        // every call. Read as trouble, it walked every shared screen down to
        // 720p at five frames a second before the line had been measured.
        let state = startAuto(SCREEN_LADDER);
        for (let reading = 0; reading < 8; reading += 1)
            state = driftAuto(
                state,
                { connection: "excellent", limitation: "bandwidth" },
                SCREEN_LADDER
            );
        expect(state.level).toBe("high");
    });

    it("drops when the encoder says the machine cannot encode it", () => {
        const after = sustained(camera(), { connection: "excellent", limitation: "cpu", fps: 30 });
        expect(after.level).toBe("high");
    });

    it("drops when the frames stop arriving, whatever anything else claims", () => {
        // The freeze somebody actually notices. Half of what the rung asked for
        // is far enough down that a camera in a dim room does not trip it.
        const after = sustained(camera(), { connection: "excellent", limitation: "none", fps: 8 });
        expect(after.level).toBe("high");
    });

    it("does not read a still screen as a stall", () => {
        // A screen nobody is touching encodes almost nothing, because there is
        // no new picture to send. Counting frames there would walk a document
        // down to 720p for doing its job perfectly - so the screen sends none.
        const after = driftAuto(
            startAuto(SCREEN_LADDER),
            { connection: "excellent", limitation: "none" },
            SCREEN_LADDER
        );
        expect(after.level).toBe("high");
    });

    it("will not drop below the floor, however bad it gets", () => {
        let state = { level: CAMERA_LADDER.floor, healthy: 0 };
        for (let attempt = 0; attempt < 5; attempt += 1) {
            state = driftAuto(state, { connection: "poor" }, CAMERA_LADDER);
        }
        expect(state.level).toBe(CAMERA_LADDER.floor);
    });

    it("blames nothing when it is already at the floor", () => {
        // Otherwise the bottom rung is marked as the one that failed, and
        // climbing out of a bad patch takes three times as long as it should.
        const after = sustained({ level: CAMERA_LADDER.floor, healthy: 0 }, { connection: "poor" });
        expect(after.blocked).toBeUndefined();
    });

    it("holds while the encoder is trimming something, even on a clean line", () => {
        // Not struggling is not the same as having room to spare. An encoder
        // already holding back is no evidence that a bigger picture would
        // arrive intact.
        const after = driftAuto(
            { level: "medium", healthy: 3 },
            { connection: "excellent", limitation: "other", fps: 24 },
            CAMERA_LADDER
        );
        expect(after.level).toBe("medium");
        expect(after.healthy).toBe(0);
    });

    it("holds on a reading nobody understands", () => {
        const after = driftAuto(
            { level: "low", healthy: 2 },
            { connection: "unknown" },
            CAMERA_LADDER
        );
        expect(after.level).toBe("low");
        expect(after.healthy).toBe(0);
    });

    it("climbs on a merely good line, since nothing is complaining", () => {
        // "Excellent" is rarer than it sounds, and waiting for it on a line that
        // is plainly fine is how the top rung never gets used.
        let state = { level: "low" as const, healthy: HEALTHY_TO_CLIMB - 1 };
        expect(
            driftAuto(state, { connection: "good", limitation: "none", fps: 20 }, CAMERA_LADDER)
                .level
        ).toBe("medium");
    });

    it("climbs only after a run of clean readings", () => {
        let state = { level: "low" as const, healthy: 0 };
        for (let reading = 1; reading < HEALTHY_TO_CLIMB; reading += 1) {
            state = driftAuto(state, clean, CAMERA_LADDER);
            expect(state.level).toBe("low");
        }
        expect(driftAuto(state, clean, CAMERA_LADDER).level).toBe("medium");
    });

    it("takes far longer to climb back into the rung that already failed", () => {
        // Without this the greedy default is a metronome: a machine that cannot
        // encode 1080p cannot encode it a minute later either, and the call
        // rediscovers that every minute for as long as it lasts.
        let state = sustained(camera(), { connection: "excellent", limitation: "cpu" });
        expect(state.level).toBe("high");
        expect(state.blocked).toBe("max");
        for (let reading = 1; reading < HEALTHY_TO_RETRY; reading += 1) {
            state = driftAuto(state, clean, CAMERA_LADDER);
            expect(state.level).toBe("high");
        }
        expect(driftAuto(state, clean, CAMERA_LADDER).level).toBe("max");
    });

    it("still climbs at the ordinary pace below the rung that failed", () => {
        // Only the retry is slow. Everything under it is ordinary ground.
        let state = {
            level: "low" as const,
            healthy: HEALTHY_TO_CLIMB - 1,
            blocked: "max" as const
        };
        expect(driftAuto(state, clean, CAMERA_LADDER).level).toBe("medium");
    });

    it("remembers the second rung that failed as well as the first", () => {
        // Remembering only the highest was the metronome one rung down: 1080p
        // fails, 720p fails, and then 720p is ordinary ground again - so the
        // call climbed into it every minute, failed, and came back, for as long
        // as it lasted. What is remembered is the lowest rung that failed.
        let state = sustained(camera(), { connection: "excellent", limitation: "cpu" });
        state = sustained(state, { connection: "excellent", limitation: "cpu" });
        expect(state.level).toBe("medium");
        expect(state.blocked).toBe("high");
        for (let reading = 1; reading < HEALTHY_TO_RETRY; reading += 1) {
            state = driftAuto(state, clean, CAMERA_LADDER);
            expect(state.level).toBe("medium");
        }
        expect(driftAuto(state, clean, CAMERA_LADDER).level).toBe("high");
    });

    it("reads the picture quickly while the call is still finding its level", () => {
        // The greedy start has to be paid for somewhere: opening at the top rung
        // means a line that cannot carry it is stuttering until the walk down
        // finishes, and at a quarter of a minute a rung that was three quarters
        // of a minute. The settling window covers the whole ladder.
        expect(quality.DRIFT_SETTLING_MS).toBeLessThan(quality.DRIFT_EVERY_MS);
        expect(quality.DRIFT_SETTLING_READS).toBeGreaterThanOrEqual(LEVELS.length - 1);
    });

    it("will not climb past the ceiling however long the line stays clean", () => {
        let state = camera();
        for (let reading = 0; reading < HEALTHY_TO_CLIMB * 4; reading += 1) {
            state = driftAuto(state, clean, CAMERA_LADDER);
        }
        expect(state.level).toBe("max");
    });

    it("holds its rung on a line that is poor half the time (BUG-0264)", () => {
        // A poor reading weighs one and a good one takes one away, so a line
        // that flickers never adds up to a drop. The browser's bandwidth
        // estimate already spends fewer bits on such a line, and the server
        // sends each viewer the layer that viewer can take; moving the
        // publisher's rung would soften the picture for everybody.
        let state = camera();
        for (let round = 0; round < 24; round += 1) {
            state = driftAuto(state, { connection: "poor" }, CAMERA_LADDER);
            state = driftAuto(state, clean, CAMERA_LADDER);
        }
        expect(state.level).toBe("max");
    });

    it("still comes down on a processor that cannot keep up half the time", () => {
        let state = camera();
        for (let round = 0; round < 24; round += 1) {
            state = driftAuto(state, { connection: "excellent", limitation: "cpu" }, CAMERA_LADDER);
            state = driftAuto(state, clean, CAMERA_LADDER);
        }
        expect(state.level).toBe(CAMERA_LADDER.floor);
    });
});

describe("reading one encoder's own stats", () => {
    it("reports no evidence rather than throwing, for a track with no report yet", () => {
        // A track published a moment ago has an empty stats array, not an
        // absent one. Reducing that with no initial value throws - inside a
        // floating promise, which used to take the whole reading down.
        expect(() => senderHealthFrom([], "excellent", true)).not.toThrow();
        expect(senderHealthFrom([], "excellent", true)).toEqual({ connection: "excellent" });
    });

    it("reports no evidence when the browser answers nothing at all", () => {
        expect(senderHealthFrom(undefined, "excellent", true)).toEqual({ connection: "excellent" });
    });

    it("reads the tallest layer's numbers, on the fallback path with three", () => {
        const health = senderHealthFrom(
            [
                { frameHeight: 180, framesPerSecond: 15 },
                { frameHeight: 720, framesPerSecond: 30, qualityLimitationReason: "none" },
                { frameHeight: 360, framesPerSecond: 24 }
            ],
            "excellent",
            true
        );
        expect(health).toEqual({ connection: "excellent", limitation: "none", fps: 30 });
    });

    it("counts a limitation named by any layer, not only the tallest", () => {
        const health = senderHealthFrom(
            [
                { frameHeight: 720, framesPerSecond: 30, qualityLimitationReason: "none" },
                { frameHeight: 360, framesPerSecond: 24, qualityLimitationReason: "bandwidth" }
            ],
            "good",
            true
        );
        expect(health.limitation).toBe("bandwidth");
    });

    it("leaves the frame count out for a screen, even with a healthy report", () => {
        // Counting frames on a still screen would read "nobody is touching it"
        // as a stall, and walk a document down to 720p for doing its job.
        const health = senderHealthFrom(
            [{ frameHeight: 1080, framesPerSecond: 2, qualityLimitationReason: "none" }],
            "excellent",
            false
        );
        expect(health.fps).toBeUndefined();
    });

    it("reads a strained machine as the processor running out, whatever the encoder says (BUG-0161)", () => {
        const stats = [{ frameHeight: 1440, framesPerSecond: 60, qualityLimitationReason: "none" }];
        expect(senderHealthFrom(stats, "excellent", false, {}, true).limitation).toBe("cpu");
        expect(senderHealthFrom(stats, "excellent", false, {}, false).limitation).toBe("none");
        // No stats is still no evidence: strain alone does not invent a reading.
        expect(senderHealthFrom([], "excellent", false, {}, true)).toEqual({
            connection: "excellent"
        });
    });
});

describe("stepping by hand", () => {
    it("stops at both ends of the range the walk is allowed", () => {
        expect(shift(CAMERA_LADDER, "low", -1)).toBe("low");
        expect(shift(CAMERA_LADDER, CAMERA_LADDER.ceiling, 1)).toBe(CAMERA_LADDER.ceiling);
    });

    it("has nowhere left to go from the top", () => {
        expect(shift(CAMERA_LADDER, "max", 1)).toBe("max");
    });
});

describe("the smaller copies of a shared screen", () => {
    it("falls back from 1080p to 720p, never to the client's 960x540", () => {
        expect(quality.screenLayers({ width: 1920, height: 1080 })).toEqual([
            { width: 1280, height: 720, maxBitrate: 1_500_000, maxFramerate: 15 }
        ]);
    });

    it("adds only the 720p copy, even under a 4K source: one extra encoder at most (BUG-0161)", () => {
        const layers = quality.screenLayers({ width: 3840, height: 2160 });
        expect(layers.map((one) => [one.width, one.height, one.maxFramerate])).toEqual([
            [1280, 720, 15]
        ]);
    });

    it("keeps an ultrawide's own shape and scales its allowance by its pixels", () => {
        const [first] = quality.screenLayers({ width: 3440, height: 1440 });
        expect(first.height).toBe(720);
        expect(first.width).toBe(1720);
        expect(first.maxBitrate).toBeGreaterThan(1_500_000);
    });

    it("never adds a copy as big as the source, and nothing for a small or unknown one", () => {
        expect(
            quality.screenLayers({ width: 1600, height: 1200 }).every((one) => one.height < 1200)
        ).toBe(true);
        expect(quality.screenLayers({ width: 1280, height: 720 })).toEqual([]);
        expect(quality.screenLayers({})).toEqual([]);
        expect(quality.screenLayers(null)).toEqual([]);
    });
});

describe("a shared game on automatic (BUG-0264)", () => {
    const busy = { connection: "excellent", limitation: "cpu" };
    const lossy = { connection: "poor", limitation: "none" };
    const calm = { connection: "excellent", limitation: "none" };
    const walk = (
        state: ReturnType<typeof startAuto>,
        health: Parameters<typeof driftAuto>[1],
        ladder: Parameters<typeof driftAuto>[2],
        readings: number
    ) => {
        let after = state;
        for (let reading = 0; reading < readings; reading += 1)
            after = driftAuto(after, health, ladder, false);
        return after;
    };

    it("never walks a share to 5 fps for a busy processor alone", () => {
        // The game itself keeps the machine busy for the whole call. Read as
        // the encoder failing, it walked the share from 1080p30 to 720p at five
        // frames a second, where the frames-encoded watch no longer runs - so
        // the game was never recognized and stayed there.
        const state = walk(startAuto(SCREEN_LADDER), busy, SCREEN_LADDER, 40);
        expect(state.level).toBe("medium");
        expect(quality.screenRung(state.level).frameRate).toBeGreaterThanOrEqual(15);
    });

    it("still lets a bad line take a still page down to the bottom rung", () => {
        const state = walk(startAuto(SCREEN_LADDER), lossy, SCREEN_LADDER, 40);
        expect(state.level).toBe("low");
    });

    it("does not drop on a single poor reading, and drops one rung at a time", () => {
        const once = driftAuto(startAuto(SCREEN_LADDER), lossy, SCREEN_LADDER, false);
        expect(once.level).toBe("high");
        const dropped = walk(startAuto(SCREEN_LADDER), lossy, SCREEN_LADDER, TROUBLE_TO_DROP);
        expect(dropped.level).toBe("medium");
    });

    it("keeps the frame rate on every rung of the moving ladder and gives up size", () => {
        const ladder = quality.SCREEN_MOTION_LADDER;
        for (const level of LEVELS)
            expect(ladder.rungs[level].frameRate).toBeGreaterThanOrEqual(30);
        expect(ladder.rungs.low.width).toBeLessThan(ladder.rungs.medium.width ?? 0);
        expect(ladder.rungs.high).toEqual(SCREEN_LADDER.rungs.high);
        expect(quality.screenLadder(true)).toBe(ladder);
        expect(quality.screenLadder(false)).toBe(SCREEN_LADDER);
        // Stepped all the way down, a moving share is smaller, not choppier.
        const state = walk(startAuto(ladder), lossy, ladder, 40);
        expect(state.level).toBe("low");
        expect(quality.screenRung(state.level, true).frameRate).toBe(30);
        expect(quality.screenEncoding(state.level, true)).toEqual({
            maxBitrate: 2_000_000,
            maxFramerate: 30
        });
        expect(screenConstraints(state.level, null, null, true).frameRate).toEqual({ ideal: 30 });
        expect(quality.screenTuning(state.level, true, true).preference).toBe("maintain-framerate");
    });

    it("keeps a document sharp and a moving share smooth", () => {
        expect(quality.screenTuning("medium", true).preference).toBe("maintain-resolution");
        expect(quality.screenTuning("medium", true, true)).toEqual({
            hint: "motion",
            preference: "maintain-framerate"
        });
    });

    it("tells a line from the processor", () => {
        expect(quality.troubleOf(lossy, SCREEN_LADDER, "high", false)).toBe("line");
        expect(quality.troubleOf({ connection: "lost" }, SCREEN_LADDER, "high", false)).toBe(
            "line"
        );
        expect(quality.troubleOf({ ...calm, rtt: 0.5 }, SCREEN_LADDER, "high", true)).toBe("line");
        expect(quality.troubleOf(busy, SCREEN_LADDER, "high", false)).toBe("encoder");
        expect(
            quality.troubleOf({ ...calm, limitation: "bandwidth" }, SCREEN_LADDER, "high", false)
        ).toBe(undefined);
    });

    it("climbs back into a rung the line failed at faster than one the processor failed at", () => {
        const byLine = walk(startAuto(SCREEN_LADDER), lossy, SCREEN_LADDER, TROUBLE_TO_DROP);
        expect(byLine).toMatchObject({ level: "medium", blocked: "high", blockedBy: "line" });
        expect(walk(byLine, calm, SCREEN_LADDER, quality.HEALTHY_TO_RETRY_LINE).level).toBe("high");
        expect(walk(byLine, calm, SCREEN_LADDER, quality.HEALTHY_TO_RETRY_LINE - 1).level).toBe(
            "medium"
        );

        const byCpu = walk(startAuto(SCREEN_LADDER), busy, SCREEN_LADDER, TROUBLE_TO_DROP / 2);
        expect(byCpu).toMatchObject({ level: "medium", blocked: "high", blockedBy: "encoder" });
        expect(walk(byCpu, calm, SCREEN_LADDER, quality.HEALTHY_TO_RETRY_LINE).level).toBe(
            "medium"
        );
        expect(walk(byCpu, calm, SCREEN_LADDER, HEALTHY_TO_RETRY).level).toBe("high");
        expect(quality.HEALTHY_TO_RETRY_LINE).toBeLessThan(HEALTHY_TO_RETRY);
    });
});
