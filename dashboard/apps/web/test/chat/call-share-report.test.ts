import { describe, expect, it, vi } from "vitest";
import { logShareReport, SHARE_LINES_PER_MINUTE } from "@/lib/chat/call-share-log";
import { shareReportFrom, shareReportSchema } from "@/app/(app)/chat/call-share-report";

const MEETING = "00000000-0000-4000-8000-000000000001";

const stats = (bytes: number, frames: number) => [
    {
        id: "O1",
        type: "outbound-rtp",
        kind: "video",
        ssrc: 1,
        rid: "h",
        bytesSent: bytes,
        frameWidth: 2560,
        frameHeight: 1440,
        framesPerSecond: 1,
        targetBitrate: 1_300_000,
        qualityLimitationReason: "bandwidth",
        encoderImplementation: "OpenH264",
        codecId: "C1"
    },
    { id: "R1", type: "remote-inbound-rtp", kind: "video", ssrc: 1, fractionLost: 0.04 },
    { id: "C1", type: "codec", mimeType: "video/H264" },
    { id: "S1", type: "media-source", kind: "video", frames },
    { id: "T1", type: "transport", selectedCandidatePairId: "P1", selectedCandidatePairChanges: 2 },
    {
        id: "P1",
        type: "candidate-pair",
        localCandidateId: "L1",
        remoteCandidateId: "X1",
        availableOutgoingBitrate: 2_900_000,
        currentRoundTripTime: 0.062
    },
    { id: "L1", type: "local-candidate", candidateType: "srflx", protocol: "udp", address: "192.0.2.7" },
    { id: "X1", type: "remote-candidate", candidateType: "host", address: "198.51.100.9" }
];

describe("a shared screen's report", () => {
    it("turns two readings into rates and carries no address", () => {
        const first = shareReportFrom(MEETING, "sharer", stats(0, 0), undefined, 0);
        const { report } = shareReportFrom(
            MEETING,
            "sharer",
            stats(2_437_500, 450),
            first.totals,
            15_000
        );
        expect(report).toMatchObject({
            capturedFps: 30,
            availableKbps: 2900,
            rttMs: 62,
            pairChanges: 2,
            localType: "srflx",
            remoteType: "host",
            protocol: "udp"
        });
        expect(report?.layers[0]).toMatchObject({
            rid: "h",
            kbps: 1300,
            targetKbps: 1300,
            fps: 1,
            limitation: "bandwidth",
            codec: "video/H264",
            lossPercent: 4
        });
        expect(JSON.stringify(report)).not.toMatch(/192\.0\.2|198\.51/);
        expect(shareReportSchema.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
    });

    it("reports nothing before there is a video stream", () => {
        expect(shareReportFrom(MEETING, "viewer", stats(0, 0), undefined, 0).report).toBeNull();
    });

    it("refuses a word that could carry an address or a line break", () => {
        const base = { meetingId: MEETING, role: "viewer", layers: [{}] };
        for (const localType of ["192.0.2.7", "a\nb", "x".repeat(41)]) {
            expect(shareReportSchema.safeParse({ ...base, localType }).success).toBe(false);
        }
        expect(shareReportSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    });

    it("stops writing lines past the minute's ceiling", () => {
        const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
        const report = shareReportSchema.parse({ meetingId: MEETING, role: "viewer", layers: [{}] });
        for (let index = 0; index < SHARE_LINES_PER_MINUTE; index++) {
            expect(logShareReport(report, 60_000)).toBe(true);
        }
        expect(logShareReport(report, 60_001)).toBe(false);
        expect(logShareReport(report, 120_000)).toBe(true);
        info.mockRestore();
    });
});
