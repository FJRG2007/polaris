/**
 * What the dish says, as plain values.
 *
 * Field numbers are from the dish's own protocol definitions (SpaceX.API.Device:
 * `device.proto`, `dish.proto`, `common.proto`, as published by the community
 * tools that read them off the dish with server reflection). A dish on newer
 * firmware may send fields not listed here; they are skipped.
 *
 * Pure: bytes in, values out, so recorded payloads can be asserted in a test.
 */

import * as pb from "./protobuf";

/** `Request.get_status` and `Request.get_history`. */
export const GET_STATUS = 1004;
export const GET_HISTORY = 1007;
const RESPONSE_STATUS = 2004;
const RESPONSE_HISTORY = 2006;

/** DishOutage.Cause. 12 was retired by the dish. */
const CAUSES: Readonly<Record<number, string>> = {
    0: "unknown",
    1: "booting",
    2: "stowed",
    3: "thermalShutdown",
    4: "noSchedule",
    5: "noSats",
    6: "obstructed",
    7: "noDownlink",
    8: "noPings",
    9: "actuatorActivity",
    10: "cableTest",
    11: "sleeping",
    13: "skySearch",
    14: "inhibitRf"
};

/** DishAlerts field numbers. An alert a newer firmware adds is not named, so not shown. */
const ALERTS: Readonly<Record<number, string>> = {
    1: "motorsStuck",
    2: "thermalShutdown",
    3: "thermalThrottle",
    4: "unexpectedLocation",
    5: "mastNotNearVertical",
    6: "slowEthernetSpeeds",
    7: "roaming",
    8: "installPending",
    9: "isHeating",
    10: "powerSupplyThermalThrottle",
    11: "isPowerSaveIdle",
    14: "dbfTelemStale",
    16: "lowMotorCurrent",
    17: "lowerSignalThanPredicted",
    18: "slowEthernetSpeeds100",
    19: "obstructionMapReset",
    20: "dishWaterDetected",
    21: "routerWaterDetected",
    22: "upsuRouterPortSlow",
    23: "noEthernetLink"
};

export const causeName = (code: number | null): string =>
    CAUSES[code ?? 0] ?? "unknown";

export interface DishStatus {
    /** "connected", or the cause of the outage it is in right now. */
    readonly state: string;
    readonly uptimeS: number | null;
    readonly softwareVersion: string | null;
    readonly hardwareVersion: string | null;
    readonly alerts: readonly string[];
    /** 0..1 */
    readonly obstructedFraction: number | null;
    readonly currentlyObstructed: boolean | null;
    readonly pingLatencyMs: number | null;
    /** 0..1 */
    readonly pingDropRate: number | null;
    readonly downlinkBps: number | null;
    readonly uplinkBps: number | null;
    readonly ethernetMbps: number | null;
}

export interface DishOutage {
    readonly cause: string;
    /** The dish's own clock, in nanoseconds; see `instantOf`. */
    readonly startNs: number;
    readonly durationMs: number;
    readonly didSwitch: boolean;
}

export interface DishHistory {
    readonly outages: readonly DishOutage[];
    /** Averages over what the dish's per-second ring holds, 0..1 and ms. */
    readonly pingDropRate: number | null;
    readonly pingLatencyMs: number | null;
}

/** The dish's answer to a call, as a message body: the response field `num`, or a refusal. */
function body(response: Uint8Array, num: number): pb.Field[] {
    const inner = pb.message(pb.readFields(response), num);
    if (!inner) throw new pb.ProtoError(`no field ${num} in the answer`);
    return inner;
}

export function decodeStatus(response: Uint8Array): DishStatus {
    const status = body(response, RESPONSE_STATUS);
    const info = pb.message(status, 1) ?? [];
    const device = pb.message(status, 2) ?? [];
    const outage = pb.message(status, 1014);
    const alerts = pb.message(status, 1005) ?? [];
    const obstruction = pb.message(status, 1004) ?? [];
    const cause = outage ? causeName(pb.uint(outage, 1)) : null;
    return {
        // The dish names no state of its own any more: connected is the absence of an outage.
        state: cause === null ? "connected" : cause === "noSchedule" ? "searching" : cause,
        uptimeS: pb.uint(device, 1),
        softwareVersion: pb.text(info, 3),
        hardwareVersion: pb.text(info, 2),
        alerts: alerts.flatMap((field) => {
            const name = ALERTS[field.num];
            return field.varint && name ? [name] : [];
        }),
        obstructedFraction: pb.float(obstruction, 1),
        currentlyObstructed: pb.bool(obstruction, 5),
        pingLatencyMs: pb.float(status, 1009),
        pingDropRate: pb.float(status, 1003),
        downlinkBps: pb.float(status, 1007),
        uplinkBps: pb.float(status, 1008),
        ethernetMbps: pb.int(status, 1016)
    };
}

/** The mean of the samples the ring holds: `current` counts samples ever written, the ring is 900 long. */
function ringMean(samples: readonly number[], current: number): number | null {
    const valid = samples.slice(0, Math.min(current, samples.length)).filter(Number.isFinite);
    return valid.length === 0 ? null : valid.reduce((sum, one) => sum + one, 0) / valid.length;
}

export function decodeHistory(response: Uint8Array): DishHistory {
    const history = body(response, RESPONSE_HISTORY);
    const current = pb.uint(history, 1) ?? 0;
    return {
        outages: pb.all(history, 1009).map((outage) => ({
            cause: causeName(pb.uint(outage, 1)),
            startNs: pb.int(outage, 2) ?? 0,
            durationMs: Math.round((pb.uint(outage, 3) ?? 0) / 1e6),
            didSwitch: pb.bool(outage, 4) ?? false
        })),
        pingDropRate: ringMean(pb.floats(history, 1001), current),
        pingLatencyMs: ringMean(pb.floats(history, 1002), current)
    };
}

/** Seconds from the GPS epoch (1980) to the Unix one, less the 18 leap seconds between them. */
const GPS_TO_UNIX_S = 315_964_800 - 18;
/** How old an outage the dish still lists can be: its list reaches back about 12 hours. */
const LISTED_FOR_MS = 14 * 24 * 3_600_000;
const SLACK_MS = 5 * 60_000;

/**
 * When an outage started, in Unix milliseconds. The dish counts its own
 * nanoseconds and the reference tools do not say from when, so the three
 * plausible origins are tried - Unix time, GPS time, and since the dish booted -
 * and the first that lands in the window the dish lists outages for wins. Null
 * when none does: the outage is not recorded rather than recorded at a time
 * that cannot be right.
 */
export function instantOf(startNs: number, uptimeS: number | null, now: number): number | null {
    const ms = startNs / 1e6;
    const candidates = [
        ms,
        ms + GPS_TO_UNIX_S * 1000,
        ...(uptimeS === null ? [] : [now - uptimeS * 1000 + ms])
    ];
    const bootOffsetOk = uptimeS !== null && ms <= uptimeS * 1000 + SLACK_MS;
    return (
        candidates.find(
            (at, index) =>
                (index !== 2 || bootOffsetOk) && at <= now + SLACK_MS && now - at <= LISTED_FOR_MS
        ) ?? null
    );
}
