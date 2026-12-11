/**
 * The phone app's performance ring: bounded, honest about dropped frames, and
 * never carrying a query string or an origin off the phone; the report the
 * server accepts is bounded the same way (BUG-0348).
 */
import { describe, expect, it } from "vitest";
import * as phonePerf from "@/lib/phone-perf";
import { phonePerfReportSchema } from "@/lib/phone-perf-report";

const record = (over: Partial<phonePerf.PerfRecord> = {}): phonePerf.PerfRecord => ({
    kind: "task",
    at: 10,
    duration: 80,
    label: "self",
    path: "/chat",
    ...over
});

const report = (over: Partial<phonePerf.PhonePerfReport> = {}): phonePerf.PhonePerfReport => ({
    path: "/chat",
    protocol: "http/1.1",
    uptimeMs: 60_000,
    screen: { width: 412, height: 915, ratio: 2.625 },
    memoryMb: 4096,
    cores: 8,
    records: [record()],
    streams: [{ path: "/api/chat/stream", openedAt: 1200 }],
    ...over
});

describe("remember", () => {
    it("keeps only the newest entries past the limit", () => {
        const ring: phonePerf.PerfRecord[] = [];
        for (let at = 0; at < 5; at++) phonePerf.remember(ring, record({ at }), 3);
        expect(ring.map((entry) => entry.at)).toEqual([2, 3, 4]);
    });
});

describe("framesDropped", () => {
    it("counts nothing for a frame on time", () => {
        expect(phonePerf.framesDropped(16.7)).toBe(0);
        expect(phonePerf.framesDropped(0)).toBe(0);
    });

    it("counts the frames a long gap skipped", () => {
        expect(phonePerf.framesDropped(50)).toBe(2);
        expect(phonePerf.framesDropped(1000)).toBe(59);
    });
});

describe("pathOnly", () => {
    it("drops the origin, the query and the fragment", () => {
        expect(phonePerf.pathOnly("https://host.example/api/x?token=1#f", "https://host.example/")).toBe("/api/x");
        expect(phonePerf.pathOnly("/api/chat/stream?c=2", "https://host.example/chat")).toBe("/api/chat/stream");
    });

    it("answers empty for something that is not an address", () => {
        expect(phonePerf.pathOnly("http://[bad", "not a base")).toBe("");
    });
});

describe("summarizePerf", () => {
    it("gives one line per kind with the count, the worst and the frames dropped", () => {
        const lines = phonePerf.summarizePerf([
            record({ duration: 60 }),
            record({ duration: 240 }),
            record({ kind: "gesture", duration: 900, dropped: 12 }),
            record({ kind: "gesture", duration: 300, dropped: 3 })
        ]);
        expect(lines).toEqual([
            { kind: "task", count: 2, worstMs: 240, dropped: 0 },
            { kind: "gesture", count: 2, worstMs: 900, dropped: 15 }
        ]);
    });
});

describe("installPhonePerf", () => {
    it("records nothing outside a phone app", () => {
        phonePerf.installPhonePerf();
        expect(phonePerf.phonePerfActive()).toBe(false);
    });
});

describe("phonePerfReportSchema", () => {
    it("accepts what the phone sends", () => {
        expect(phonePerfReportSchema.safeParse(report()).success).toBe(true);
        expect(phonePerfReportSchema.safeParse(report({ memoryMb: null, cores: null, streams: [] })).success).toBe(true);
    });

    it("refuses more records or streams than the phone keeps", () => {
        const records = Array.from({ length: phonePerf.RING_SIZE + 1 }, () => record());
        expect(phonePerfReportSchema.safeParse(report({ records })).success).toBe(false);
        const streams = Array.from({ length: phonePerf.MAX_STREAMS + 1 }, () => ({ path: "/s", openedAt: 0 }));
        expect(phonePerfReportSchema.safeParse(report({ streams })).success).toBe(false);
    });

    it("refuses an unknown kind, a negative duration, an extra field and an overlong label", () => {
        const bad = [
            report({ records: [record({ kind: "other" as phonePerf.PerfKind })] }),
            report({ records: [record({ duration: -1 })] }),
            { ...report(), extra: true },
            report({ records: [record({ label: "x".repeat(501) })] })
        ];
        for (const body of bad) expect(phonePerfReportSchema.safeParse(body).success).toBe(false);
    });
});
