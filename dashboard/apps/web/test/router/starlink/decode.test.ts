import * as fx from "./fixtures";
import { describe, expect, it } from "vitest";
import { frame, unframe } from "@/lib/router/starlink/transport";
import { emptyRequest, readFields, ProtoError } from "@/lib/router/starlink/protobuf";
import { decodeHistory, decodeStatus, GET_HISTORY, GET_STATUS, instantOf } from "@/lib/router/starlink/decode";

describe("the requests", () => {
    it("encodes get_status and get_history as one empty sub-message", () => {
        // (1004 << 3) | 2 = 8034 = varint e2 3e; then a zero length.
        expect([...emptyRequest(GET_STATUS)]).toEqual([0xe2, 0x3e, 0x00]);
        // (1007 << 3) | 2 = 8058 = varint fa 3e.
        expect([...emptyRequest(GET_HISTORY)]).toEqual([0xfa, 0x3e, 0x00]);
    });
});

describe("decodeStatus", () => {
    const device = [...fx.bytes(1, [...fx.str(2, "rev3_proto2"), ...fx.str(3, "2026.12.0.mr1")])];
    const state = [...fx.bytes(2, fx.int(1, 93_784))];
    const obstruction = fx.bytes(1004, [...fx.float(1, 0.0412), ...fx.int(5, 1)]);
    const alerts = fx.bytes(1005, [...fx.int(5, 1), ...fx.int(7, 0), ...fx.int(21, 1), ...fx.int(99, 1)]);

    it("reads a connected dish", () => {
        const status = decodeStatus(
            fx.statusAnswer([
                ...device,
                ...state,
                ...obstruction,
                ...alerts,
                ...fx.float(1009, 38.5),
                ...fx.float(1003, 0.01),
                ...fx.float(1007, 120_000_000),
                ...fx.float(1008, 9_500_000),
                ...fx.int(1016, 1000)
            ])
        );
        expect(status).toMatchObject({
            state: "connected",
            uptimeS: 93_784,
            softwareVersion: "2026.12.0.mr1",
            hardwareVersion: "rev3_proto2",
            currentlyObstructed: true,
            ethernetMbps: 1000,
            downlinkBps: 120_000_000,
            uplinkBps: 9_500_000
        });
        expect(status.obstructedFraction).toBeCloseTo(0.0412, 4);
        expect(status.pingLatencyMs).toBeCloseTo(38.5, 3);
        expect(status.pingDropRate).toBeCloseTo(0.01, 4);
        // A set alert is named, an unset one is not, and a number the table lacks is skipped.
        expect(status.alerts).toEqual(["mastNotNearVertical", "routerWaterDetected"]);
    });

    it("names the outage the dish is in as its state", () => {
        expect(decodeStatus(fx.statusAnswer(fx.bytes(1014, fx.int(1, 5)))).state).toBe("noSats");
        expect(decodeStatus(fx.statusAnswer(fx.bytes(1014, fx.int(1, 4)))).state).toBe("searching");
    });

    it("reads NaN as no value", () => {
        const status = decodeStatus(fx.statusAnswer(fx.float(1009, Number.NaN)));
        expect(status.pingLatencyMs).toBeNull();
        expect(status.uptimeS).toBeNull();
    });

    it("refuses an answer that carries no status", () => {
        expect(() => decodeStatus(fx.historyAnswer([]))).toThrow(ProtoError);
    });
});

describe("decodeHistory", () => {
    it("reads the outages and the means of the ring it holds", () => {
        const history = decodeHistory(
            fx.historyAnswer([
                ...fx.int(1, 3),
                ...fx.packedFloats(1001, [0, 0.5, 1, 0.9]),
                ...fx.packedFloats(1002, [30, 50, Number.NaN, 99]),
                ...fx.outage(6, 1_790_000_000n * fx.NS, 45n * fx.NS),
                ...fx.outage(5, 1_790_000_600n * fx.NS, 2n * fx.NS)
            ])
        );
        expect(history.outages).toEqual([
            { cause: "obstructed", startNs: 1_790_000_000e9, durationMs: 45_000, didSwitch: true },
            { cause: "noSats", startNs: 1_790_000_600e9, durationMs: 2000, didSwitch: true }
        ]);
        // current = 3: only the first three samples were ever written.
        expect(history.pingDropRate).toBeCloseTo(0.5, 5);
        expect(history.pingLatencyMs).toBeCloseTo(40, 5);
    });

    it("reads unpacked repeated floats too", () => {
        const one = (value: number) => fx.float(1002, value);
        const history = decodeHistory(fx.historyAnswer([...fx.int(1, 900), ...one(20), ...one(40)]));
        expect(history.pingLatencyMs).toBeCloseTo(30, 5);
    });

    it("has no outages and no means when the ring is empty", () => {
        expect(decodeHistory(fx.historyAnswer([...fx.int(1, 0)]))).toEqual({
            outages: [],
            pingDropRate: null,
            pingLatencyMs: null
        });
    });
});

describe("the wire", () => {
    it("skips fields it does not know and refuses a truncated message", () => {
        expect(readFields(Uint8Array.from(fx.int(9999, 1))).length).toBe(1);
        expect(() => readFields(Uint8Array.from([0x0a, 0x05, 0x01]))).toThrow(ProtoError);
        expect(() => readFields(Uint8Array.from([0x0a]))).toThrow(ProtoError);
        expect(() => readFields(Uint8Array.from([0x0b]))).toThrow(ProtoError);
    });

    it("frames a message and reads a reply with its trailers", () => {
        const body = Uint8Array.from([1, 2, 3]);
        const sent = frame(body);
        expect([...sent.slice(0, 5)]).toEqual([0, 0, 0, 0, 3]);
        const trailers = new TextEncoder().encode("grpc-status: 0\r\n");
        const trailerFrame = new Uint8Array(5 + trailers.length);
        trailerFrame[0] = 0x80;
        new DataView(trailerFrame.buffer).setUint32(1, trailers.length);
        trailerFrame.set(trailers, 5);
        const reply = Uint8Array.from([...sent, ...trailerFrame]);
        const { message, status } = unframe(reply);
        expect([...(message ?? [])]).toEqual([1, 2, 3]);
        expect(status).toBe(0);
        expect(() => unframe(sent.slice(0, 6))).toThrow();
    });
});

describe("instantOf", () => {
    const now = Date.UTC(2026, 11, 18, 12, 0, 0);

    it("takes a Unix stamp as it is", () => {
        const at = now - 120_000;
        expect(instantOf(at * 1e6, 5000, now)).toBeCloseTo(at, -1);
    });

    it("takes a GPS stamp, 18 leap seconds and 1980 earlier", () => {
        const at = now - 120_000;
        const gpsMs = at - (315_964_800 - 18) * 1000;
        expect(instantOf(gpsMs * 1e6, 5000, now)).toBeCloseTo(at, -1);
    });

    it("takes a stamp counted from boot", () => {
        const uptimeS = 7200;
        const sinceBootMs = 3_600_000;
        expect(instantOf(sinceBootMs * 1e6, uptimeS, now)).toBe(now - uptimeS * 1000 + sinceBootMs);
    });

    it("records nothing at a time that cannot be right", () => {
        expect(instantOf((now + 3_600_000) * 1e6, null, now)).toBeNull();
        expect(instantOf(5e18, null, now)).toBeNull();
    });
});
