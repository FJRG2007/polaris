/** What a router's tools accept: targets, sources, bounds and MAC addresses. */

import { describe, expect, it } from "vitest";
import * as shapes from "@/lib/router/tools/shapes";

const ROUTER = "5b6f1c2e-3a4d-4e8f-9a0b-1c2d3e4f5a6b";

describe("isTarget", () => {
    it("accepts host names and addresses", () => {
        for (const one of ["example.test", "10.0.0.9", "a-b.example.test.", "2001:db8::1", "host"])
            expect(shapes.isTarget(one), one).toBe(true);
    });

    it("refuses what is neither", () => {
        for (const one of [
            "",
            "10.0.0.256",
            "999.1.1.1",
            "-bad.test",
            "a b.test",
            "x;reset",
            "ex_ample.test",
            "http://example.test",
            "a".repeat(254)
        ])
            expect(shapes.isTarget(one), one).toBe(false);
    });
});

describe("pingSchema", () => {
    const base = { routerId: ROUTER, target: " example.test ", count: 4 };

    it("trims the target and defaults the source to the router's choice", () => {
        const parsed = shapes.pingSchema.parse(base);
        expect(parsed.target).toBe("example.test");
        expect(parsed.source).toEqual({ kind: "auto" });
    });

    it("holds the count to its cap", () => {
        expect(shapes.pingSchema.safeParse({ ...base, count: 11 }).success).toBe(false);
        expect(shapes.pingSchema.safeParse({ ...base, count: 0 }).success).toBe(false);
        expect(shapes.pingSchema.safeParse({ ...base, count: 1.5 }).success).toBe(false);
        expect(shapes.pingSchema.safeParse({ ...base, count: 10 }).success).toBe(true);
    });

    it("checks the source", () => {
        const source = (value: unknown) =>
            shapes.pingSchema.safeParse({ ...base, source: value }).success;
        expect(source({ kind: "interface", name: "ether1" })).toBe(true);
        expect(source({ kind: "address", address: "10.0.0.2" })).toBe(true);
        expect(source({ kind: "address", address: "10.0.0.2; /system reset" })).toBe(false);
        expect(source({ kind: "interface", name: 'a"b' })).toBe(false);
    });
});

describe("tracerouteSchema", () => {
    const base = { routerId: ROUTER, target: "10.0.0.9", count: 1, maxHops: 12, timeoutMs: 1000 };

    it("accepts the defaults and refuses a run that could outlast the router's request", () => {
        expect(shapes.tracerouteSchema.safeParse(base).success).toBe(true);
        const long = shapes.tracerouteSchema.safeParse({ ...base, maxHops: 30 });
        expect(long.success).toBe(false);
        expect(long.error?.issues[0]?.message).toBe("tooLong");
        expect(shapes.tracerouteSchema.safeParse({ ...base, count: 3, maxHops: 10 }).success).toBe(
            false
        );
    });

    it("names the most hops that fit the budget", () => {
        const most = shapes.traceHopsLimit(1, 1000);
        expect(most).toBe(14);
        expect(shapes.tracerouteSchema.safeParse({ ...base, maxHops: most }).success).toBe(true);
        expect(shapes.tracerouteSchema.safeParse({ ...base, maxHops: most + 1 }).success).toBe(
            false
        );
        expect(shapes.traceHopsLimit(1, 200)).toBe(shapes.TRACE_HOPS.max);
    });
});

describe("torchSchema", () => {
    it("caps the duration", () => {
        const torch = (seconds: number) =>
            shapes.torchSchema.safeParse({ routerId: ROUTER, interface: "ether1", seconds })
                .success;
        expect(torch(10)).toBe(true);
        expect(torch(11)).toBe(false);
        expect(torch(0)).toBe(false);
    });
});

describe("wakeSchema and normalizeMac", () => {
    it("holds a MAC as uppercase pairs with colons", () => {
        expect(shapes.normalizeMac("02:00:00:00:00:0a")).toBe("02:00:00:00:00:0A");
        expect(shapes.normalizeMac(" 02-00-00-00-00-0b ")).toBe("02:00:00:00:00:0B");
        expect(shapes.normalizeMac("020000000001")).toBe("02:00:00:00:00:01");
        expect(shapes.normalizeMac("02:00:00:00:00")).toBeNull();
        expect(shapes.normalizeMac("zz:00:00:00:00:01")).toBeNull();
    });

    it("refuses a bad MAC", () => {
        const wake = (mac: string) =>
            shapes.wakeSchema.safeParse({ routerId: ROUTER, mac, interface: "bridge" });
        expect(wake("02:00:00:00:00:01").success).toBe(true);
        expect(wake("nope").success).toBe(false);
        expect(wake("02:00:00:00:00:01").data?.mac).toBe("02:00:00:00:00:01");
    });
});
