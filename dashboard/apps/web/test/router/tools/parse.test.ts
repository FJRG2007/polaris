/**
 * What a RouterOS router's ping, traceroute, torch and monitor-traffic print,
 * as rows. The records are shaped as the REST API prints them (every value a
 * string) with neutral addresses.
 */

import { describe, expect, it } from "vitest";
import * as parse from "@/lib/router/tools/parse";

describe("parseRosTime", () => {
    it("reads RouterOS durations in milliseconds", () => {
        expect(parse.parseRosTime("1ms234us")).toBe(1.234);
        expect(parse.parseRosTime("12ms")).toBe(12);
        expect(parse.parseRosTime("1s500ms")).toBe(1500);
        expect(parse.parseRosTime("250us")).toBe(0.25);
        expect(parse.parseRosTime("2.5")).toBe(2.5);
    });

    it("gives null for what is not a time, never zero", () => {
        expect(parse.parseRosTime(undefined)).toBeNull();
        expect(parse.parseRosTime("")).toBeNull();
        expect(parse.parseRosTime("timeout")).toBeNull();
        expect(parse.parseRosTime("5xs")).toBeNull();
    });
});

describe("readPing", () => {
    const records = [
        {
            seq: "0",
            host: "10.0.0.9",
            size: "56",
            ttl: "64",
            time: "1ms200us",
            sent: "1",
            received: "1",
            "packet-loss": "0"
        },
        { seq: "1", status: "timeout", sent: "2", received: "1", "packet-loss": "50" },
        {
            seq: "2",
            host: "10.0.0.9",
            size: "56",
            ttl: "64",
            time: "3ms",
            sent: "3",
            received: "2",
            "packet-loss": "33",
            "min-rtt": "1ms200us",
            "avg-rtt": "2ms100us",
            "max-rtt": "3ms"
        }
    ];

    it("lists each probe, marks the one nobody answered, and takes the router's totals", () => {
        const result = parse.readPing(records);
        expect(result.replies.map((one) => one.timeMs)).toEqual([1.2, null, 3]);
        expect(result.replies[1]?.status).toBe("timeout");
        expect(result.summary).toEqual({
            sent: 3,
            received: 2,
            lossPercent: 33,
            minMs: 1.2,
            avgMs: 2.1,
            maxMs: 3
        });
    });

    it("works the totals out from the rows when the router prints none", () => {
        const result = parse.readPing([
            { seq: "0", host: "10.0.0.9", time: "2ms" },
            { seq: "1", status: "timeout" }
        ]);
        expect(result.summary.sent).toBe(2);
        expect(result.summary.received).toBe(1);
        expect(result.summary.lossPercent).toBe(50);
        expect(result.summary.avgMs).toBe(2);
    });

    it("reads an empty answer as nothing sent", () => {
        expect(parse.readPing([]).summary).toEqual({
            sent: 0,
            received: 0,
            lossPercent: 0,
            minMs: null,
            avgMs: null,
            maxMs: null
        });
    });
});

describe("summarizeReplies", () => {
    it("totals probes added one at a time", () => {
        const summary = parse.summarizeReplies([
            { seq: 0, host: "10.0.0.9", ttl: 64, size: 56, timeMs: 4, status: "" },
            { seq: 1, host: "", ttl: null, size: null, timeMs: null, status: "timeout" },
            { seq: 2, host: "10.0.0.9", ttl: 64, size: 56, timeMs: 8, status: "" },
            { seq: 3, host: "10.0.0.9", ttl: 64, size: 56, timeMs: 6, status: "" }
        ]);
        expect(summary).toMatchObject({
            sent: 4,
            received: 3,
            lossPercent: 25,
            minMs: 4,
            avgMs: 6,
            maxMs: 8
        });
    });
});

describe("readTraceroute", () => {
    it("keeps only the router's last pass of the table", () => {
        const hops = parse.readTraceroute([
            {
                ".section": "0",
                address: "10.0.0.1",
                loss: "0%",
                sent: "1",
                last: "1.1",
                avg: "1.1",
                best: "1.1",
                worst: "1.1"
            },
            {
                ".section": "1",
                address: "10.0.0.1",
                loss: "0%",
                sent: "2",
                last: "1.3",
                avg: "1.2",
                best: "1.1",
                worst: "1.3"
            },
            { ".section": "1", address: "", loss: "100%", sent: "2" },
            {
                ".section": "1",
                address: "10.0.0.7",
                loss: "0%",
                sent: "2",
                last: "9ms",
                avg: "9",
                best: "8",
                worst: "10"
            }
        ]);
        expect(hops.map((one) => one.hop)).toEqual([1, 2, 3]);
        expect(hops[0]).toMatchObject({ address: "10.0.0.1", sent: 2, avgMs: 1.2, worstMs: 1.3 });
        expect(hops[1]).toMatchObject({ address: "", lossPercent: 100, lastMs: null });
        expect(hops[2]?.lastMs).toBe(9);
    });

    it("takes records without sections as one pass", () => {
        expect(
            parse.readTraceroute([{ address: "10.0.0.1" }, { address: "10.0.0.2" }])
        ).toHaveLength(2);
        expect(parse.readTraceroute([])).toEqual([]);
    });
});

describe("readTorch", () => {
    const records = [
        {
            "src-address": "10.0.0.20",
            "dst-address": "203.0.113.5",
            "ip-protocol": "tcp",
            "src-port": "50000",
            "dst-port": "443",
            tx: "1000",
            rx: "9000"
        },
        {
            "src-address": "10.0.0.21",
            "dst-address": "203.0.113.6",
            "ip-protocol": "udp",
            tx: "5000000",
            rx: "100"
        },
        { "mac-protocol": "arp", tx: "0", rx: "0" }
    ];

    it("orders flows by what they moved and names the clients it knows", () => {
        const rows = parse.readTorch(records, new Map([["10.0.0.20", "Laptop"]]));
        expect(rows.map((one) => one.src)).toEqual(["10.0.0.21", "10.0.0.20"]);
        expect(rows[1]).toMatchObject({
            srcName: "Laptop",
            dstName: null,
            dstPort: 443,
            rxBps: 9000
        });
        expect(rows[0]?.srcPort).toBeNull();
    });

    it("drops rows with no address and caps the list", () => {
        const many = Array.from({ length: 80 }, (_, index) => ({
            "src-address": `10.0.1.${index}`,
            "dst-address": "203.0.113.5",
            tx: String(index),
            rx: "0"
        }));
        expect(parse.readTorch(many)).toHaveLength(parse.TORCH_ROWS);
        expect(parse.readTorch(many)[0]?.src).toBe("10.0.1.79");
        expect(parse.readTorch([{ tx: "5" }])).toEqual([]);
    });

    it("reads only the last pass of a torch that refreshed", () => {
        const flow = {
            "src-address": "10.0.0.20",
            "dst-address": "203.0.113.5",
            "ip-protocol": "tcp"
        };
        const rows = parse.readTorch([
            { ".section": "0", ...flow, tx: "100", rx: "0" },
            { ".section": "1", ...flow, tx: "300", rx: "0" },
            { ".section": "2", ...flow, tx: "200", rx: "0" },
            {
                ".section": "2",
                "src-address": "10.0.0.21",
                "dst-address": "203.0.113.6",
                tx: "50",
                rx: "0"
            }
        ]);
        expect(rows.map((one) => [one.src, one.txBps])).toEqual([
            ["10.0.0.20", 200],
            ["10.0.0.21", 50]
        ]);
    });
});

describe("readTraffic and formatBps", () => {
    it("reads the rates of each interface", () => {
        const rows = parse.readTraffic([
            {
                name: "ether1",
                "rx-bits-per-second": "12300000",
                "tx-bits-per-second": "800",
                "rx-packets-per-second": "10",
                "tx-packets-per-second": "2"
            },
            { "rx-bits-per-second": "1" }
        ]);
        expect(rows).toEqual([
            { name: "ether1", rxBps: 12_300_000, txBps: 800, rxPps: 10, txPps: 2 }
        ]);
    });

    it("says a rate in the largest unit that keeps it short", () => {
        expect(parse.formatBps(800)).toBe("800 bps");
        expect(parse.formatBps(12_300_000)).toBe("12.3 Mbps");
        expect(parse.formatBps(940_000_000)).toBe("940 Mbps");
        expect(parse.formatBps(2_500_000_000)).toBe("2.5 Gbps");
    });
});

describe("graphedInterfaces", () => {
    it("lists the enabled entries only", () => {
        expect(
            parse.graphedInterfaces([
                { interface: "all", disabled: "false" },
                { interface: "ether2", disabled: "true" }
            ])
        ).toEqual(["all"]);
        expect(
            parse.graphedInterfaces([
                { interface: "all", "allow-address": "10.0.0.0/8" },
                { interface: "all", "allow-address": "192.168.0.0/16" }
            ])
        ).toEqual(["all"]);
        expect(parse.graphedInterfaces([])).toEqual([]);
    });
});
