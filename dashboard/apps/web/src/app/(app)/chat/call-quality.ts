"use client";

/**
 * How much picture a call sends.
 *
 * Two ladders - one for the camera, one for a shared screen - and one setting
 * per ladder, kept for this browser. Each rung is a capture size, a framerate
 * and a ceiling on the bits, and the three move together because they have to:
 * a 180p picture given a 3 Mbps allowance is 3 Mbps of 180p, which is worse than
 * useless. The numbers are the media server client's own presets rather than
 * invented ones, so they are the sizes the layer machinery is built around.
 *
 * The default is `auto`, and auto means **the top of the ladder until something
 * says otherwise**. It opens every call at the best rung there is and only comes
 * down on evidence - see `driftAuto`. Somebody who would rather decide for
 * themselves picks a rung and it stays there, which is the point of the setting:
 * a laptop on tethered data and a desk on fiber want opposite things and neither
 * is a bug.
 *
 * Auto used to stop one rung short, on the reasoning that the top is a decision
 * somebody makes rather than somewhere a connection wanders. That was wrong in
 * practice: it meant a line that could carry 1080p all day never sent it, and
 * the setting existed to work around the default rather than to serve a
 * preference. Being greedy is only reckless without a way to notice - and there
 * is one, which is the rest of this file.
 *
 * Kept per browser rather than per account, like the volumes and the microphone
 * cleanup: it is a fact about a line and a machine, not about a person.
 */

import { withCameraDevice } from "./camera-device";
import { streamRung, streamShape } from "./stream-shape";
import { hostDataSaver } from "@/lib/host-internet";
import { useCallback, useEffect, useState } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";

/** A rung, once auto has resolved to one. */
export type CallLevel = "low" | "medium" | "high" | "max";

/** What somebody chose: a rung, or letting the connection choose. */
export type CallQuality = "auto" | CallLevel;

/** Low to high. The order is the ladder - `shift` walks this array. */
export const LEVELS: readonly CallLevel[] = ["low", "medium", "high", "max"];

const QUALITIES: readonly CallQuality[] = ["auto", ...LEVELS];

/** One rung: what to ask the device for, and what to let the encoder spend. */
export interface QualityRung {
    /** Absent on the top screen rung, which is "whatever the display is". */
    readonly width?: number;
    readonly height?: number;
    readonly frameRate: number;
    readonly maxBitrate: number;
    /** What the reader sees on the bar, as a key of the chat catalog. */
    readonly label: NamespaceKey<"chat">;
    /** The size, said plainly, for the line under the bar. */
    readonly detail: string;
    /** The same, when it has words in it rather than only numbers. */
    readonly detailKey?: NamespaceKey<"chat">;
}

export interface QualityLadder {
    readonly rungs: Readonly<Record<CallLevel, QualityRung>>;
    /** Where auto starts, and the highest rung it will climb back to. */
    readonly ceiling: CallLevel;
    /** The lowest rung auto will drop to. Below this is not a call. */
    readonly floor: CallLevel;
    /**
     * The lowest rung auto will drop to for the processor alone, when it is
     * above `floor`. Only the line takes the picture lower: a rung that saves
     * processor by giving up frames is the wrong trade for a picture that may
     * be moving, and the encoder already sheds load by itself under its
     * degradation preference.
     */
    readonly encoderFloor?: CallLevel;
}

/**
 * The camera.
 *
 * The allowances are well above the sizes they carry, deliberately. A ceiling is
 * not a target - the encoder spends what the picture needs and the bandwidth
 * estimator never lets it spend more than the line has - so a generous one costs
 * nothing on a line that cannot use it and is the whole difference on a line
 * that can. The old numbers were a codec generation behind: they were chosen for
 * an encoder that needed every bit, and starving the current one of headroom is
 * how a fast connection ends up looking like a slow one.
 */
export const CAMERA_LADDER: QualityLadder = {
    rungs: {
        low: {
            width: 320,
            height: 180,
            frameRate: 20,
            maxBitrate: 250_000,
            label: "callQuality.low",
            detail: "180p"
        },
        medium: {
            width: 640,
            height: 360,
            frameRate: 24,
            maxBitrate: 800_000,
            label: "callQuality.medium",
            detail: "360p"
        },
        high: {
            width: 1280,
            height: 720,
            frameRate: 30,
            maxBitrate: 2_500_000,
            label: "callQuality.high",
            detail: "720p"
        },
        max: {
            width: 1920,
            height: 1080,
            frameRate: 30,
            maxBitrate: 5_000_000,
            label: "callQuality.highest",
            detail: "1080p"
        }
    },
    ceiling: "max",
    floor: "low"
};

/**
 * A shared screen.
 *
 * The framerate is the interesting axis here rather than the size, because a
 * screen is two different things: a document, which wants every pixel and does
 * not move, and a video or a game, which wants every frame and forgives a soft
 * one. So the rungs climb in framerate first and the encoder is told which of
 * the two it is looking at - see `screenIsMotion`.
 *
 * The top rung is the source: the display at its own resolution and up to
 * sixty frames a second, uncapped, with an allowance to match - a 4K monitor
 * full of small text, or a game, is the one thing in a call that can genuinely
 * use that much, and giving it less is how a shared terminal comes out
 * unreadable and a game comes out choppy. It stays on the menu for whoever picks
 * it.
 *
 * Auto opens at the source at 30 fps. It used to open at 1080p30, and on any
 * monitor larger than that it meant every share started out scaled down: a
 * 1440p or 4K screen of small text arrived soft for no reason anybody chose
 * (BUG-0332). 1080p was chosen for the sharer's processor (BUG-0161): three
 * software VP8 copies of the source at 1440p60 cost 1.12 cores, hardware H.264
 * at 1080p30 with one extra copy 0.35. The frame rate and the encoders changed
 * between those two as well as the size, and a share now goes out as hardware
 * H.264 with one extra copy whatever its rung. Sixty frames stays a choice
 * (`max`), and a machine that cannot keep up with its own size is walked down
 * to 1080p by the same evidence as ever.
 */
export const SCREEN_LADDER: QualityLadder = {
    rungs: {
        low: {
            width: 1280,
            height: 720,
            frameRate: 5,
            maxBitrate: 800_000,
            label: "callQuality.low",
            detail: "720p, 5 fps"
        },
        medium: {
            width: 1920,
            height: 1080,
            frameRate: 15,
            maxBitrate: 3_000_000,
            label: "callQuality.medium",
            detail: "1080p, 15 fps"
        },
        // No size: the display's own, kept within `SCREEN_MAX_PIXELS`.
        high: {
            frameRate: 30,
            maxBitrate: 8_000_000,
            label: "callQuality.high",
            detail: "Source, 30 fps",
            detailKey: "callQuality.fullSize30"
        },
        max: {
            frameRate: 60,
            maxBitrate: 12_000_000,
            label: "callQuality.highest",
            detail: "Source, 60 fps",
            detailKey: "callQuality.fullSize"
        }
    },
    ceiling: "high",
    floor: "low",
    // The processor alone stops at 15 fps. Under it the frames-encoded watch
    // (`screenStarved`) no longer runs, so a game walked there by a busy
    // machine was never recognized as one and sat at 5 fps for the rest of the
    // call (BUG-0264).
    encoderFloor: "medium"
};

/**
 * A shared screen that has been seen moving - a game or a film.
 *
 * Every rung keeps the frame rate and steps the size and the allowance down
 * instead, which is what `maintain-framerate` and the "motion" hint ask of the
 * encoder (W3C mst-content-hint 4.3): a game gets smaller before it gets
 * choppy. The two lower rungs are
 * the media client's own `ScreenSharePresets` h720fps30 and h1080fps30; the top
 * two are the screen ladder's, so a share recognized as moving at the ceiling
 * keeps exactly what it was sent with.
 */
export const SCREEN_MOTION_LADDER: QualityLadder = {
    rungs: {
        low: {
            width: 1280,
            height: 720,
            frameRate: 30,
            maxBitrate: 2_000_000,
            label: "callQuality.low",
            detail: "720p, 30 fps"
        },
        medium: {
            width: 1920,
            height: 1080,
            frameRate: 30,
            maxBitrate: 5_000_000,
            label: "callQuality.medium",
            detail: "1080p, 30 fps"
        },
        high: SCREEN_LADDER.rungs.high,
        max: SCREEN_LADDER.rungs.max
    },
    ceiling: "high",
    floor: "low"
};

/** The ladder auto walks a shared screen on: the moving one once the share has
 *  been seen moving. */
export function screenLadder(moving = false): QualityLadder {
    return moving ? SCREEN_MOTION_LADDER : SCREEN_LADDER;
}

/** At or above this many frames a second, a screen is being watched rather than
 *  read. */
const MOTION_FROM_FPS = 30;

/**
 * Whether this rung is carrying moving pictures rather than a document.
 *
 * It decides two things the browser cannot work out for itself: the content hint
 * the encoder is given, and what it should give up first when the line narrows.
 * Read off the framerate, because the framerate is exactly what somebody was
 * choosing between when they moved the bar - nobody asks for 5 fps to watch a
 * video on.
 */
export function screenIsMotion(level: CallLevel, moving = false): boolean {
    return screenRung(level, moving).frameRate >= MOTION_FROM_FPS;
}

/**
 * The rung a shared screen is actually sent at: the frame rate and resolution
 * somebody chose for their stream (`stream-shape`), or else the ladder's rung.
 */
export function screenRung(level: CallLevel, moving = false): QualityRung {
    const shape = streamShape();
    return shape ? streamRung(shape) : screenLadder(moving).rungs[level];
}

/** What the encoder may spend on a shared screen at this rung. */
export function screenEncoding(
    level: CallLevel,
    moving = false
): { maxBitrate: number; maxFramerate: number } {
    const rung = screenRung(level, moving);
    return { maxBitrate: rung.maxBitrate, maxFramerate: rung.frameRate };
}

function index(level: CallLevel): number {
    return LEVELS.indexOf(level);
}

/** One rung along, stopping at the ends auto is allowed to reach. */
export function shift(ladder: QualityLadder, level: CallLevel, by: number): CallLevel {
    const low = index(ladder.floor);
    const high = index(ladder.ceiling);
    // Clamped from both directions, so a hand-picked rung above the ceiling is
    // brought back into range rather than climbing further.
    const wanted = Math.min(high, Math.max(low, index(level) + by));
    return LEVELS[wanted] ?? level;
}

/** How auto is doing: the rung it settled on, how long it has looked good, and
 *  the rung it has already failed at. */
export interface AutoState {
    readonly level: CallLevel;
    /** Consecutive healthy readings since the last change. */
    readonly healthy: number;
    /**
     * The lowest rung that has had to be abandoned in this call, if any.
     *
     * Climbing back into it, or into anything above it, takes far longer than
     * climbing anywhere else, and that is what stops the greedy default from
     * turning into a metronome: a machine that cannot encode 1080p cannot encode
     * it a minute later either, and without this the call would rediscover that
     * every minute for as long as it lasted, changing resolution each time.
     *
     * The lowest rather than the highest, because a line that failed at 1080p
     * and then failed at 720p has said something about 720p that remembering
     * only 1080p throws away - and throwing it away is the same metronome one
     * rung down, which is where it was actually found.
     */
    readonly blocked?: CallLevel;
    /** How much trouble has piled up at this rung - see `TROUBLE_TO_DROP`. */
    readonly troubled?: number;
    /** What brought it down to `blocked` - see `Trouble`. Absent reads as the
     *  encoder, the slower of the two retries. */
    readonly blockedBy?: Trouble;
}

/**
 * Why the picture is in trouble, because the two causes heal differently.
 *
 * "line": packets going missing, or a backup line queueing. A line recovers -
 * a wifi wobble or a busy minute passes - so the rung it failed at is worth
 * trying again soon.
 *
 * "encoder": the browser naming the processor (`qualityLimitationReason`
 * "cpu"), the whole machine short of it, or frames that stop. A machine that
 * could not encode a rung cannot encode it a minute later either, so its retry
 * waits far longer, and the processor alone never takes a ladder below its
 * `encoderFloor`.
 *
 * The encoder naming the bandwidth is neither: that is the estimate still
 * climbing, already answered by fewer bits on the same rung.
 */
export type Trouble = "line" | "encoder";

/**
 * What the encoder and the connection are saying about the picture going out.
 *
 * Two sources, because they know different things. The media server's read of
 * the line notices packets going missing; the browser's own encoder is the only
 * thing that knows it is being held back, and by which of the two things that
 * hold it back. `qualityLimitationReason` is the whole reason auto can afford to
 * be greedy: "none" is the encoder saying it produced everything it was asked
 * for, which is a far better license to ask for more than a guess from RTT.
 */
export interface CallHealth {
    /** "excellent", "good", "poor", "lost" or "unknown". */
    readonly connection: string;
    /** "none", "bandwidth", "cpu" or "other". Absent where the browser does not
     *  report it, which is not evidence of anything either way. */
    readonly limitation?: string;
    /**
     * Frames a second actually going out.
     *
     * Camera only, and that is not an oversight. A screen that nobody is
     * touching legitimately encodes almost nothing - there is no new picture to
     * send - so a low count there means the share is working perfectly, and
     * reading it as trouble would walk a still document down to 720p for no
     * reason. A camera always has noise in it and always has frames.
     */
    readonly fps?: number;
    /** Round trip to the media server, in seconds, off the selected candidate
     *  pair. Absent where the browser has not measured one yet. */
    readonly rtt?: number;
    /** The browser's estimate of what the uplink can carry, in bits a second.
     *  Absent where it has not formed one. */
    readonly available?: number;
    /**
     * Shared screen only: the largest copy encodes a sliver of what is captured
     * while the encoder names the bandwidth - see `screenLineStarved`. A share
     * the line cannot carry at its size looks like this, and nothing else in
     * the reading says so: a "bandwidth" limitation alone is the estimate still
     * climbing, and a screen's frame count alone cannot tell a still page from
     * a starved one.
     */
    readonly stalled?: boolean;
}

/** What the transport says about the uplink, read off one sender's report. */
export interface Uplink {
    readonly rtt?: number;
    readonly available?: number;
}

/** One entry of an RTC stats report, narrowed to what `uplinkFrom` reads. */
export interface UplinkStatEntry {
    readonly id?: string;
    readonly type?: string;
    readonly state?: string;
    readonly nominated?: boolean;
    readonly selected?: boolean;
    readonly selectedCandidatePairId?: string;
    readonly currentRoundTripTime?: number;
    readonly availableOutgoingBitrate?: number;
}

/**
 * The round trip and the send estimate of the connection a sender is on.
 *
 * The pair the transport names as selected, when it names one; otherwise the
 * one flagged selected (Firefox), then a nominated pair that succeeded. A
 * report with none of those says nothing about the line, which is not the
 * same as saying it is bad.
 */
export function uplinkFrom(entries: Iterable<UplinkStatEntry> | undefined): Uplink {
    if (!entries) return {};
    const all = [...entries];
    const pairs = all.filter((entry) => entry.type === "candidate-pair");
    const named = all.find((entry) => entry.type === "transport")?.selectedCandidatePairId;
    const pair =
        (named ? pairs.find((entry) => entry.id === named) : undefined) ??
        pairs.find((entry) => entry.selected) ??
        pairs.find((entry) => entry.nominated && entry.state === "succeeded");
    if (!pair) return {};
    const rtt = finite(pair.currentRoundTripTime);
    const available = finite(pair.availableOutgoingBitrate);
    return {
        ...(rtt !== undefined ? { rtt } : {}),
        ...(available !== undefined ? { available } : {})
    };
}

function finite(value: number | undefined): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** One report from a sender's own stats, narrowed to what the walk reads. */
export interface SenderStatEntry {
    readonly qualityLimitationReason?: string;
    readonly framesPerSecond?: number;
    readonly frameHeight?: number;
}

/**
 * Turns one encoder's stats into a reading `driftAuto` can use.
 *
 * Empty rather than absent is the ordinary case, not a strange one: a track
 * published a moment ago has no outbound report yet. It is the same "no
 * evidence" as a browser that answers nothing, and it has to be checked for,
 * because reducing an empty array with no initial value throws - inside a
 * floating promise, which would take the screen's reading down with the
 * camera's.
 *
 * `strained` is the system saying the whole machine is short of processor
 * (`call-pressure`). It is read as the encoder's own "cpu", because that is
 * what it means for the call: the rung costs more than this computer has, and
 * a shared game was slowing down everything on it, the mouse included, long
 * before the encoder itself started dropping frames (BUG-0161).
 */
export function senderHealthFrom(
    stats: readonly SenderStatEntry[] | undefined,
    connection: string,
    countFrames: boolean,
    uplink: Uplink = {},
    strained = false
): CallHealth {
    if (!stats || stats.length === 0) return { connection, ...uplink };
    const top = stats.reduce((best, entry) =>
        (entry.frameHeight ?? 0) > (best.frameHeight ?? 0) ? entry : best
    );
    // Any layer naming a limit is the encoder being held back, so the whole
    // picture is. On the current codec there is one entry; the fallback path
    // has three, and a complaint from any of them counts.
    const limited = stats.find(
        (entry) => entry.qualityLimitationReason && entry.qualityLimitationReason !== "none"
    );
    return {
        connection,
        limitation: strained
            ? "cpu"
            : (limited?.qualityLimitationReason ?? top.qualityLimitationReason),
        fps: countFrames ? top.framesPerSecond : undefined,
        ...uplink
    };
}

/** Readings in a row before auto tries a bigger picture. Half a minute of calm:
 *  a rung is only ever left on sustained, severe trouble (see
 *  `TROUBLE_TO_DROP`), so coming back has to be quick (BUG-0264). */
export const HEALTHY_TO_CLIMB = 2;

/** The same, for climbing back into the rung the processor already failed at.
 *  Four times as long: a machine that could not encode it has been wrong there
 *  before, and a picture that changes size every minute is worse than either. */
export const HEALTHY_TO_RETRY = 8;

/** The same, for a rung the line failed at: a minute. A line that has been
 *  clean that long has usually recovered. */
export const HEALTHY_TO_RETRY_LINE = 4;

/**
 * How much trouble it takes to bring the picture down a rung.
 *
 * Almost never, on purpose. What the encoder sends is already decided per
 * packet by the browser's bandwidth estimate - an encoding's `maxBitrate` is a
 * ceiling the transport further constrains, not a target - and what each viewer
 * receives is chosen per viewer by the media server among the layers
 * (simulcast/SVC, `call-layer`, dynacast). Moving the publisher's own rung
 * changes the picture for everybody, so it is kept for what those cannot
 * absorb: a processor that cannot encode the rung, or a line that has been
 * badly lossy for well over a minute.
 *
 * A reading adds its weight (`troubleWeight`) and a clean one takes one away.
 * The processor weighs two, so three readings in a row drop a rung; a "poor"
 * line weighs one, so it takes six in a row - a minute and a half - and a line
 * that is poor about half the time never drops at all; a lost one weighs three.
 * One bad reading used to be enough, and one poor reading on a shared game was
 * what took it down to five frames a second (BUG-0264).
 */
export const TROUBLE_TO_DROP = 6;

/** What one struggling reading adds - see `TROUBLE_TO_DROP`. */
export function troubleWeight(health: CallHealth, trouble: Trouble): number {
    if (trouble === "encoder") return 2;
    // Two readings: a share at one frame a second is not worth a minute and a
    // half of waiting, and it is only ever reported on measured frames.
    if (health.stalled) return 3;
    return health.connection === "lost" ? 3 : 1;
}

/** Below this share of the frames a rung asked for, the picture is stuttering
 *  whatever anything else claims. Half is deliberately far down - a camera in a
 *  dim room legitimately drops to two thirds on its own. */
const STALLING_BELOW = 0.5;

/** How often the picture is read. Not an event: the client reports a change of
 *  connection quality, and a line that is quietly excellent for ten minutes
 *  reports nothing at all - so a call that dropped a rung during one bad minute
 *  would never climb back. */
export const DRIFT_EVERY_MS = 15_000;

/**
 * How often the picture is read while a call is still finding its level, and how
 * many readings that lasts.
 *
 * Auto opens at the top rung on purpose, which means a line that cannot carry it
 * has to be walked down - and at the ordinary cadence walking three rungs is
 * three quarters of a minute of stuttering before the call settles, on exactly
 * the connections least able to afford it. So the first few readings come
 * quickly: long enough to cover the whole ladder, over before anybody has
 * finished saying hello.
 */
export const DRIFT_SETTLING_MS = 5_000;

/** Readings taken at the settling cadence before the ordinary one takes over.
 *  One more than the rungs there are to come down, so the walk finishes inside
 *  the window rather than on its edge. */
export const DRIFT_SETTLING_READS = LEVELS.length;

/**
 * A round trip, in seconds, that says the line is queueing rather than merely
 * far away. Satellite and mobile backup lines sit well under it when they are
 * idle; past it, packets are waiting behind each other, which is a line full.
 * Only read while the data saver is on.
 */
export const SAVER_QUEUED_RTT_S = 0.4;

/**
 * The share of a rung's allowance the uplink estimate has to cover before auto
 * climbs into it while the data saver is on. Not all of it: the allowance is a
 * ceiling the encoder rarely reaches, and the estimate only grows with traffic.
 */
export const SAVER_CLIMB_SHARE = 0.6;

/** Whether something is actually going wrong, as opposed to merely not being
 *  perfect. Only these bring the picture down; the data saver adds one more,
 *  a line that has started to queue.
 *
 *  The encoder saying it is short of bandwidth is not one of them. It says so
 *  for the first seconds of every call, while the estimate is still climbing
 *  to what the line can really carry, and on a full line it is already
 *  answering it itself by spending fewer bits on the same rung - which is what
 *  every other call app relies on. Read as trouble, it walked every shared
 *  screen to the bottom of the ladder before the line had been measured. What
 *  the call actually suffers from - lost packets, a machine that cannot keep up,
 *  frames that stop - still counts. */
export function troubleOf(
    health: CallHealth,
    ladder: QualityLadder,
    level: CallLevel,
    saver: boolean
): Trouble | undefined {
    if (health.connection === "poor" || health.connection === "lost") return "line";
    if (saver && health.rtt !== undefined && health.rtt >= SAVER_QUEUED_RTT_S) return "line";
    // The machine cannot encode this rung: no amount of bandwidth fixes that.
    if (health.limitation === "cpu") return "encoder";
    if (health.stalled) return "line";
    if (health.fps === undefined) return undefined;
    return health.fps < ladder.rungs[level].frameRate * STALLING_BELOW ? "encoder" : undefined;
}

/** Whether there is room to ask for more. Stricter than "not struggling": an
 *  encoder already trimming something is not evidence that a bigger picture
 *  would arrive intact. */
function comfortable(health: CallHealth, next: QualityRung, saver: boolean): boolean {
    if (health.limitation !== undefined && health.limitation !== "none") return false;
    // On a backup line the climb also wants the estimate to say the bigger rung
    // fits. Without an estimate it is not held back: no evidence is not a cap.
    if (
        saver &&
        health.available !== undefined &&
        health.available < next.maxBitrate * SAVER_CLIMB_SHARE
    )
        return false;
    return health.connection === "excellent" || health.connection === "good";
}

/** The lower of two rungs, either of which may be absent. */
function lower(one: CallLevel | undefined, two: CallLevel): CallLevel {
    if (!one) return two;
    return index(one) <= index(two) ? one : two;
}

/**
 * What auto should do next, given how the picture is doing right now.
 *
 * Down once the trouble is real, up slowly, and that asymmetry is the whole
 * design. Dropping a rung costs a softer picture and buys back the call, so it
 * waits only for the trouble to be sustained - see `TROUBLE_TO_DROP`; climbing
 * one costs the call again if the guess was wrong, so it waits until things
 * have been convincingly fine.
 *
 * The point of reading the encoder rather than only the connection is that it
 * lets the default be greedy. Asking for the top rung and watching for a
 * complaint beats settling for the middle and never finding out - and the
 * complaint, when it comes, is specific: this machine cannot encode that, or
 * this line cannot carry it.
 */
export function driftAuto(
    state: AutoState,
    health: CallHealth,
    ladder: QualityLadder,
    saver = hostDataSaver()
): AutoState {
    const trouble = troubleOf(health, ladder, state.level, saver);
    if (trouble) {
        const troubled = (state.troubled ?? 0) + troubleWeight(health, trouble);
        if (troubled < TROUBLE_TO_DROP) return { ...state, healthy: 0, troubled };
        // The processor alone stops at the ladder's encoder floor; only the
        // line takes the picture below it.
        const floor = trouble === "encoder" ? ladder.encoderFloor : undefined;
        const held = floor !== undefined && index(state.level) <= index(floor);
        const down = held ? state.level : shift(ladder, state.level, -1);
        // Remembered only where there was somewhere to fall from. At the
        // floor the rung is not what is wrong, and blaming it would make
        // every climb out of a bad patch take three minutes.
        if (down === state.level) return { ...state, healthy: 0, troubled: 0 };
        const blocked = lower(state.blocked, state.level);
        return {
            level: down,
            healthy: 0,
            troubled: 0,
            blocked,
            // Whatever failed the lowest rung is what its retry waits on.
            blockedBy: blocked === state.blocked ? state.blockedBy : trouble
        };
    }
    const troubled = Math.max(0, (state.troubled ?? 0) - 1);
    const next = shift(ladder, state.level, 1);
    if (!comfortable(health, ladder.rungs[next], saver)) return { ...state, healthy: 0, troubled };
    const healthy = state.healthy + 1;
    // At or above the rung that failed, not merely equal to it. Equality alone
    // damped exactly one rung, and the one under it went back to the ordinary
    // pace - so a call that had already given up on two of them climbed into the
    // second every minute, failed, and came back down.
    const slow = state.blocked !== undefined && index(next) >= index(state.blocked);
    const retry = state.blockedBy === "line" ? HEALTHY_TO_RETRY_LINE : HEALTHY_TO_RETRY;
    const needed = slow ? retry : HEALTHY_TO_CLIMB;
    if (healthy < needed) return { ...state, healthy, troubled };
    return { ...state, level: next, healthy: 0, troubled: 0 };
}

/** Where auto begins a call: the best rung there is. A line is presumed fine
 *  until it says otherwise - starting cautiously and working up means every call
 *  opens soft, and most calls are short enough that it never gets there. */
export function startAuto(ladder: QualityLadder): AutoState {
    return { level: ladder.ceiling, healthy: 0 };
}

/**
 * The rung actually in force: the one somebody picked, or the one auto is on.
 *
 * The data saver is not a ceiling here any more. It used to hold every call to
 * the middle rung while the server was on its backup line, which meant a sharer
 * on a line with room to spare could not make a page of text readable however
 * far they moved the bar. A rung somebody picks is now what they get; what the
 * saver changes is how auto walks - see `driftAuto` - so a backup line comes
 * down only when it is actually full.
 */
export function levelOf(setting: CallQuality, auto: CallLevel): CallLevel {
    return setting === "auto" ? auto : setting;
}

/**
 * How a shared screen should be encoded at this rung.
 *
 * The content hint is read off the framerate, as `screenIsMotion` is, and a
 * screen auto has had to bring down is hinted as detail. Until the share is
 * seen to be moving, what it gives up under pressure is frames, never size.
 *
 * `moving` is what the encoder showed rather than what the rung guessed - see
 * `screenStarved`. A screen found starving is a game or a film, and from then
 * on it is hinted motion and keeps its frames, giving up size instead: the
 * W3C default for a "motion" track (mst-content-hint, section 4.3).
 */
export function screenTuning(
    level: CallLevel,
    degraded: boolean,
    moving = false
): { hint: "motion" | "detail"; preference: RTCDegradationPreference } {
    // Under processor or line pressure the encoder itself sheds resolution and
    // keeps the frames under this preference (Chromium's resource adaptation),
    // so a moving share is walked on a ladder that never gives up frames.
    if (moving) return { hint: "motion", preference: "maintain-framerate" };
    const motion = !degraded && screenIsMotion(level);
    // Whatever the content, a shared screen keeps its size and gives up frames
    // when the line narrows - what nobody notices on a page of text. Giving up
    // size instead is how a 1080p share reached a viewer with a fast
    // connection at 540p (BUG-0036). A game is the exception, and it is caught
    // by what the encoder does with it rather than guessed (BUG-0161).
    //
    // The exception is a share still on the top of its ladder, sent at 30 fps or
    // more: held to every pixel it overshoots its allowance on any picture that
    // moves, and the encoder answers by dropping nearly all the frames - the
    // slideshow of a film or an animated page watched through a call (BUG-0407).
    // `balanced` lets the encoder give up some size as well as frames, only
    // while it is actually overused, so a still page, which never overuses it,
    // stays at its full size and sharp. A screen auto has brought down keeps
    // `detail` and every pixel.
    return motion
        ? { hint: "motion", preference: "balanced" }
        : { hint: "detail", preference: "maintain-resolution" };
}

/** One entry of a shared screen's stats report, narrowed to what
 *  `screenFramesFrom` reads. */
export interface FrameStatEntry {
    readonly id?: string;
    readonly type?: string;
    readonly kind?: string;
    readonly frames?: number;
    readonly framesEncoded?: number;
    readonly frameWidth?: number;
    readonly active?: boolean;
    readonly qualityLimitationReason?: string;
}

/** Frames counted on a shared screen at one moment: captured from the screen,
 *  and encoded on its largest copy that is being sent. */
export interface ScreenFrames {
    readonly at: number;
    readonly captured: number;
    /** Encoded frames per copy, by stats id, with the copy's width. */
    readonly encoded: ReadonlyMap<
        string,
        { readonly frames: number; readonly width: number; readonly limited?: string }
    >;
}

/** Below this many captured frames a second the screen is not moving enough to
 *  judge: a still page captures next to nothing, and encodes all of it. */
const STARVED_FROM_FPS = 10;
/** A copy encoding under this share of what is captured is being starved. A
 *  still page measured 0.69 under load, a game 0.03. */
const STARVED_SHARE = 0.25;
/** Captured frames a second from which a copy the encoder blames on the
 *  bandwidth is judged. Lower than `STARVED_FROM_FPS`: a document being scrolled
 *  or typed in captures a handful of frames, which is exactly what a relayed
 *  uplink turns into the one frame a second somebody reported - and the
 *  encoder naming the bandwidth is what keeps a still page out of it. */
const LINE_STARVED_FROM_FPS = 2;

/** The frames a shared screen's report counts, or null when it has none. */
export function screenFramesFrom(
    entries: Iterable<FrameStatEntry> | undefined,
    at: number
): ScreenFrames | null {
    if (!entries) return null;
    let captured: number | undefined;
    const encoded = new Map<string, { frames: number; width: number; limited?: string }>();
    for (const entry of entries) {
        if (entry.kind !== undefined && entry.kind !== "video") continue;
        if (entry.type === "media-source" && typeof entry.frames === "number")
            captured = entry.frames;
        if (
            entry.type === "outbound-rtp" &&
            entry.id &&
            entry.active !== false &&
            typeof entry.framesEncoded === "number"
        ) {
            encoded.set(entry.id, {
                frames: entry.framesEncoded,
                width: entry.frameWidth ?? 0,
                limited: entry.qualityLimitationReason
            });
        }
    }
    if (captured === undefined || encoded.size === 0) return null;
    return { at, captured, encoded };
}

/**
 * Whether a shared screen is moving faster than its encoder is allowed to keep
 * up with, between two readings.
 *
 * Held to its full size (`maintain-resolution`), a high-motion picture - a
 * game - overshoots its allowance on every frame and the encoder drops nearly
 * all of them: 1.9 encoded frames a second from a 60 fps source, measured,
 * which is the share that freezes while the pointer still moves. The browser
 * reports no limitation while it does this, so the walk down never sees it.
 * The largest copy is the one judged, since it is the one watched.
 */
export function screenStarved(before: ScreenFrames | null, after: ScreenFrames | null): boolean {
    const read = starvation(before, after);
    return (
        !!read && read.captured >= STARVED_FROM_FPS && read.encoded < read.captured * STARVED_SHARE
    );
}

/**
 * Whether the line, not the content, is what keeps a shared screen from
 * moving: a share the sender's uplink cannot carry at its size, which the
 * encoder reports as "bandwidth" while it sends a frame or two a second of a
 * window that is changing (a relayed remote sharer, 1440p at 8 Mbps).
 *
 * `screenStarved` cannot see it - it needs ten captured frames a second, and
 * walks the share to the motion ladder, which is the wrong answer here: the
 * share has to get smaller, not keep its frames. This is read by auto as
 * trouble on the line (`CallHealth.stalled`).
 */
export function screenLineStarved(
    before: ScreenFrames | null,
    after: ScreenFrames | null
): boolean {
    const read = starvation(before, after);
    return (
        !!read &&
        read.limited === "bandwidth" &&
        read.captured >= LINE_STARVED_FROM_FPS &&
        read.encoded < read.captured * STARVED_SHARE
    );
}

/** Frames a second captured and encoded on the largest copy seen in both
 *  readings, or null when there is nothing to compare. */
function starvation(
    before: ScreenFrames | null,
    after: ScreenFrames | null
): { captured: number; encoded: number; limited?: string } | null {
    if (!before || !after) return null;
    const seconds = (after.at - before.at) / 1000;
    if (seconds < 1) return null;
    const captured = (after.captured - before.captured) / seconds;
    let top: { frames: number; width: number; limited?: string; id: string } | undefined;
    for (const [id, copy] of after.encoded) {
        if (!before.encoded.has(id)) continue;
        if (!top || copy.width > top.width) top = { ...copy, id };
    }
    if (!top) return null;
    const encoded = (top.frames - (before.encoded.get(top.id)?.frames ?? 0)) / seconds;
    return { captured, encoded, limited: top.limited };
}

/** One extra, smaller copy of a shared screen, in the shape the media client's
 *  `VideoPreset` takes. */
export interface ScreenLayer {
    readonly width: number;
    readonly height: number;
    readonly maxBitrate: number;
    readonly maxFramerate: number;
}

/** The copy every share falls back to first: 720p at 15 fps, LiveKit's own
 *  `ScreenSharePresets.h720fps15` (1.5 Mbps). Sharp enough to read code on. */
const SCREEN_FALLBACK = { edge: 720, frameRate: 15, maxBitrate: 1_500_000 } as const;

/**
 * The smaller copies a shared screen is sent with beside its own size.
 *
 * Left to the media client, a screen gets one copy at half its size and a
 * quarter of its allowance: 960x540 under a 1080p share, the only thing the
 * server could forward whenever the full copy was not getting through
 * (BUG-0036). Here the fallback is 720p, so a share that has to come down
 * lands on something still readable. It is the only extra copy: every copy is
 * one more encoder on the sharer's machine, and a 1080p copy between a source
 * and 720p made three of them (BUG-0161). No copy is ever the source's own size: a second
 * full-size encode is the sharer's machine doing the hardest work twice.
 *
 * Sizes are cut on the short edge, in the screen's own shape, and each copy's
 * allowance is scaled by its pixels against the preset it came from.
 */
export function screenLayers(
    source: { readonly width?: number; readonly height?: number } | null | undefined
): ScreenLayer[] {
    const width = source?.width ?? 0;
    const height = source?.height ?? 0;
    if (width <= 0 || height <= 0) return [];
    const edge = Math.min(width, height);
    const layer = (preset: {
        edge: number;
        frameRate: number;
        maxBitrate: number;
    }): ScreenLayer => {
        const scale = preset.edge / edge;
        const w = Math.round((width * scale) / 2) * 2;
        const h = Math.round((height * scale) / 2) * 2;
        const pixels = (w * h) / ((preset.edge * 16 * preset.edge) / 9);
        return {
            width: w,
            height: h,
            maxBitrate: Math.round(preset.maxBitrate * Math.max(pixels, 0.5)),
            maxFramerate: preset.frameRate
        };
    };
    const layers: ScreenLayer[] = [];
    if (edge > SCREEN_FALLBACK.edge) layers.push(layer(SCREEN_FALLBACK));
    return layers;
}

/**
 * What to ask the browser for when opening a camera.
 *
 * Every size is `ideal`, never `exact`, and that is not a detail: a webcam that
 * cannot do 720p must still open at whatever it can do. An exact constraint it
 * cannot meet is an `OverconstrainedError`, which is a call with no picture - a
 * quality setting that can leave somebody invisible is worse than no setting.
 * The device itself is the exception, and is exact for the reason it always was:
 * quietly opening a camera nobody chose is worse than saying it could not.
 */
export function cameraConstraints(
    level: CallLevel,
    deviceId?: string,
    /** The size the camera is delivering now, when it is already open. */
    shape?: { readonly width?: number; readonly height?: number } | null
): MediaTrackConstraints {
    const rung = CAMERA_LADDER.rungs[level];
    // One edge, never both. A width and a height together name a shape as well
    // as a size, and a camera of any other shape is cropped to it: a 4:3 webcam
    // lost its top and bottom, and a phone held upright sent a strip across its
    // middle - a face cut off at the forehead and chin. The rung's long edge is
    // the size; the camera keeps its own shape. Upright once it is known to be,
    // so the long edge is the one that runs up the picture.
    const upright = Boolean(shape?.width && shape?.height && shape.height > shape.width);
    const size = {
        ...(upright ? { height: { ideal: rung.width } } : { width: { ideal: rung.width } }),
        frameRate: { ideal: rung.frameRate }
    };
    // A device named here is somebody choosing one now, and is exact. Otherwise
    // the one this browser was told to prefer, which is `ideal` for the reason
    // the sizes are: it may name a camera unplugged three days ago, and that
    // must never be why a call opens with no picture.
    return deviceId ? { ...size, deviceId: { exact: deviceId } } : withCameraDevice(size);
}

/**
 * The most pixels a shared screen is sent with: a 4K display's worth.
 *
 * A 4K monitor goes out at its full size; a larger capture - a 7680x2160
 * super-ultrawide, two screens side by side, an 8K panel - is scaled down to this
 * many pixels in its own shape. Sent at full size, a 7680x2160 screen at 60 fps
 * was more than the sharer's machine could encode (the whole computer stuttered
 * while sharing) and more than a viewer's could decode (BUG-0026).
 */
export const SCREEN_MAX_PIXELS = 3840 * 2160;

/** The bound that brings a screen of this size within `SCREEN_MAX_PIXELS`,
 *  keeping its shape, or nothing when it already fits. */
export function screenFit(
    source: { readonly width?: number; readonly height?: number } | null | undefined,
    maxPixels: number = SCREEN_MAX_PIXELS
): MediaTrackConstraints {
    const width = source?.width ?? 0;
    const height = source?.height ?? 0;
    if (width <= 0 || height <= 0 || width * height <= maxPixels) return {};
    const scale = Math.sqrt(maxPixels / (width * height));
    return {
        width: { max: Math.floor(width * scale) },
        height: { max: Math.floor(height * scale) }
    };
}

/**
 * What to ask the browser for when sharing a screen.
 *
 * The top rung names no size at all, which is what "the display's own
 * resolution" means here - and on Safari it is the only thing that works, since
 * naming any resolution there caps the capture far below what was asked for.
 */
export function screenConstraints(
    level: CallLevel,
    /** The size the screen is being captured at now, when it already is. */
    shape?: { readonly width?: number; readonly height?: number } | null,
    /** The screen's own size, when it is open: the top rung keeps it within
     *  `SCREEN_MAX_PIXELS` rather than handing it back at full size. */
    source?: { readonly width?: number; readonly height?: number } | null,
    /** Seen moving - see `SCREEN_MOTION_LADDER`. */
    moving = false
): MediaTrackConstraints {
    const rung = screenRung(level, moving);
    // One edge, for the reason the camera gets one: a 16:10 laptop, an
    // ultrawide or a monitor turned upright keeps its own shape rather than
    // being cut to the rung's.
    const upright = Boolean(shape?.width && shape?.height && shape.height > shape.width);
    return {
        ...(rung.width && rung.height
            ? upright
                ? { height: { ideal: rung.width } }
                : { width: { ideal: rung.width } }
            : screenFit(source)),
        frameRate: { ideal: rung.frameRate }
    };
}

/** What the encoder is allowed to spend, in the shape the media server's client
 *  takes it. Kept here beside the capture size so the two cannot drift. */
export function encodingFor(
    ladder: QualityLadder,
    level: CallLevel
): { maxBitrate: number; maxFramerate: number } {
    const rung = ladder.rungs[level];
    return { maxBitrate: rung.maxBitrate, maxFramerate: rung.frameRate };
}

/**
 * Narrow a picture that is already open, without renegotiating.
 *
 * This is how auto moves: the track keeps its publication, its encoder and its
 * subscribers, and simply produces fewer, smaller frames. Republishing instead
 * would cost everybody in the call a second of black rectangle every time the
 * wifi wobbled, which is a cure worse than the disease.
 *
 * A refusal is ignored on purpose. Virtual cameras and some capture cards reject
 * `applyConstraints` outright, and the honest outcome there is the picture they
 * were already sending.
 */
export async function retune(
    track: MediaStreamTrack | null,
    want: MediaTrackConstraints
): Promise<void> {
    if (!track) return;
    await track.applyConstraints(want).catch(() => undefined);
}

const CAMERA_KEY = "polaris.call.quality.camera";
const SCREEN_KEY = "polaris.call.quality.screen";

/** What somebody who has never touched it gets, on both ladders. */
export const QUALITY_DEFAULT: CallQuality = "auto";

/** Same-tab announcement: the storage event only reaches other tabs. */
const CHANGED = "polaris:call-quality";

function read(key: string): CallQuality {
    if (typeof window === "undefined") return QUALITY_DEFAULT;
    try {
        const raw = window.localStorage.getItem(key);
        // Local storage belongs to whoever owns the browser, so anything that is
        // not a rung is treated as unset rather than handed to a constraint.
        return QUALITIES.includes(raw as CallQuality) ? (raw as CallQuality) : QUALITY_DEFAULT;
    } catch {
        return QUALITY_DEFAULT;
    }
}

function write(key: string, value: CallQuality): void {
    if (typeof window === "undefined") return;
    try {
        if (value === QUALITY_DEFAULT) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
    } catch {
        // It still applies to this call; it just will not be remembered.
    }
    window.dispatchEvent(new Event(CHANGED));
}

export function cameraQuality(): CallQuality {
    return read(CAMERA_KEY);
}

export function screenQuality(): CallQuality {
    return read(SCREEN_KEY);
}

export function setCameraQuality(value: CallQuality): void {
    write(CAMERA_KEY, value);
}

export function setScreenQuality(value: CallQuality): void {
    write(SCREEN_KEY, value);
}

/** The two settings, and a way to change either. Read after mount rather than
 *  during render: the server has no local storage, and a value taken during
 *  render would not match the markup it sent. */
export function useCallQuality(): {
    camera: CallQuality;
    screen: CallQuality;
    setCamera: (value: CallQuality) => void;
    setScreen: (value: CallQuality) => void;
} {
    const [camera, setCameraState] = useState<CallQuality>(QUALITY_DEFAULT);
    const [screen, setScreenState] = useState<CallQuality>(QUALITY_DEFAULT);

    useEffect(() => {
        const sync = () => {
            setCameraState(cameraQuality());
            setScreenState(screenQuality());
        };
        sync();
        window.addEventListener(CHANGED, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(CHANGED, sync);
            window.removeEventListener("storage", sync);
        };
    }, []);

    const setCamera = useCallback((value: CallQuality) => {
        setCameraState(value);
        setCameraQuality(value);
    }, []);

    const setScreen = useCallback((value: CallQuality) => {
        setScreenState(value);
        setScreenQuality(value);
    }, []);

    return { camera, screen, setCamera, setScreen };
}
