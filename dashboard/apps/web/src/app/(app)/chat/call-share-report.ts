/**
 * What a shared screen is really doing, written into the server's log.
 *
 * A share that arrives at one frame a second (BUG-0446) can be the capture, the
 * encoder, the sharer's line or the viewer's, and only the two browsers can tell
 * them apart - so while a screen is shared, each end sends a few figures every
 * quarter of a minute and the server writes them as one line. Figures and short
 * fixed words only: no address, name or content.
 *
 * Pure, and read by both ends: the browser builds a report, the route checks it.
 */

import { z } from "zod";

/** How often each end reports while a screen is shared. */
export const SHARE_REPORT_EVERY_MS = 15_000;

const count = z.number().finite().min(0).max(1e12).optional();
const WORD = /^[A-Za-z0-9 _/()-]{1,40}$/;
/** A short word out of the stats ("bandwidth", "host", "video/H264"). No dots,
 *  so an address cannot ride in one. */
const word = z.string().regex(WORD).optional();

const layer = z
    .object({
        rid: word,
        width: count,
        height: count,
        fps: count,
        kbps: count,
        targetKbps: count,
        limitation: word,
        encoder: word,
        decoder: word,
        codec: word,
        lost: count,
        lossPercent: count,
        rttMs: count,
        freezes: count,
        jitterBufferMs: count
    })
    .strict();

export const shareReportSchema = z
    .object({
        meetingId: z.string().uuid(),
        role: z.enum(["sharer", "viewer"]),
        capturedFps: count,
        availableKbps: count,
        rttMs: count,
        pairChanges: count,
        localType: word,
        remoteType: word,
        protocol: word,
        layers: z.array(layer).min(1).max(4)
    })
    .strict();

export type ShareReport = z.infer<typeof shareReportSchema>;
type Layer = z.infer<typeof layer>;

/** One entry of a `getStats` report, narrowed to what is read here. */
export interface ShareStatEntry {
    readonly id?: string;
    readonly type?: string;
    readonly kind?: string;
    readonly [field: string]: unknown;
}

/** The running totals of one reading, to turn the next one into rates. */
export interface ShareTotals {
    readonly at: number;
    readonly bytes: Readonly<Record<string, number>>;
    readonly captured: number | null;
}

const num = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
        ? Math.round(value * 1000) / 1000
        : undefined;
const text = (value: unknown): string | undefined =>
    typeof value === "string" && WORD.test(value) ? value : undefined;
const thousandth = (value: number | undefined) =>
    value === undefined ? undefined : Math.round(value / 1000);
const millis = (value: number | undefined) =>
    value === undefined ? undefined : Math.round(value * 1000);

/**
 * A report from one track's stats, and the totals the next call needs. The
 * report is null until there is a video stream to speak of.
 */
export function shareReportFrom(
    meetingId: string,
    role: ShareReport["role"],
    entries: Iterable<ShareStatEntry>,
    before: ShareTotals | undefined,
    at: number
): { report: ShareReport | null; totals: ShareTotals } {
    const all = new Map<string, ShareStatEntry>();
    for (const entry of entries) all.set(entry.id ?? String(all.size), entry);
    const list = [...all.values()];
    const video = (type: string) =>
        list.filter((entry) => entry.type === type && entry.kind === "video");
    const ref = (value: unknown) => (typeof value === "string" ? all.get(value) : undefined);
    const seconds = before ? (at - before.at) / 1000 : 0;
    const bytes: Record<string, number> = {};
    const sharer = role === "sharer";

    const layers = video(sharer ? "outbound-rtp" : "inbound-rtp")
        .slice(0, 4)
        .map((entry): Layer => {
            const key = String(entry.ssrc ?? entry.id);
            const total = num(sharer ? entry.bytesSent : entry.bytesReceived);
            if (total !== undefined) bytes[key] = total;
            const earlier = before?.bytes[key];
            // What the far end reported back about this copy, for a sharer.
            const remote = video("remote-inbound-rtp").find((other) => other.ssrc === entry.ssrc);
            const emitted = num(entry.jitterBufferEmittedCount);
            const delay = num(entry.jitterBufferDelay);
            const fraction = num(remote?.fractionLost);
            return {
                rid: text(entry.rid),
                width: num(entry.frameWidth),
                height: num(entry.frameHeight),
                // Absent from the stats means no frame in the last second.
                fps: num(entry.framesPerSecond) ?? 0,
                kbps:
                    seconds > 0 && total !== undefined && earlier !== undefined && total >= earlier
                        ? Math.round(((total - earlier) * 8) / seconds / 1000)
                        : undefined,
                targetKbps: thousandth(num(entry.targetBitrate)),
                limitation: text(entry.qualityLimitationReason),
                encoder: text(entry.encoderImplementation),
                decoder: text(entry.decoderImplementation),
                codec: text(ref(entry.codecId)?.mimeType),
                lost: num(sharer ? remote?.packetsLost : entry.packetsLost),
                lossPercent: fraction === undefined ? undefined : Math.round(fraction * 100),
                rttMs: millis(num(remote?.roundTripTime)),
                freezes: num(entry.freezeCount),
                jitterBufferMs:
                    delay !== undefined && emitted
                        ? Math.round((delay / emitted) * 1000)
                        : undefined
            };
        });

    const captured = num(video("media-source")[0]?.frames) ?? null;
    const totals: ShareTotals = { at, bytes, captured };
    if (layers.length === 0) return { report: null, totals };

    const transport = list.find((entry) => entry.type === "transport");
    const pair = ref(transport?.selectedCandidatePairId);
    const local = ref(pair?.localCandidateId);
    const earlier = before?.captured;
    return {
        totals,
        report: {
            meetingId,
            role,
            capturedFps:
                seconds > 0 && captured !== null && earlier != null && captured >= earlier
                    ? Math.round((captured - earlier) / seconds)
                    : undefined,
            availableKbps: thousandth(num(pair?.availableOutgoingBitrate)),
            rttMs: millis(num(pair?.currentRoundTripTime)),
            pairChanges: num(transport?.selectedCandidatePairChanges),
            localType: text(local?.candidateType),
            remoteType: text(ref(pair?.remoteCandidateId)?.candidateType),
            protocol: text(local?.protocol),
            layers
        }
    };
}
