/** gRPC, metrics, game and group monitors: the judging, without a socket. */

import { describe, expect, it } from "vitest";
import { evaluate, type CheckSpec } from "@/lib/monitors/checks";
import { checkInput } from "@/lib/monitors/schemas";
import { grpcHealthRequest, grpcServing, groupUp, metricHolds } from "@/lib/monitors/kinds";

const PAGE = [
    "# TYPE up gauge",
    'up{job="api",instance="a"} 1',
    'up{job="web"} 0',
    "upstream_total 9",
    "queue_depth 12.5 1700000000"
].join("\n");

describe("a metrics rule", () => {
    it("reads the series the selector names", () => {
        expect(metricHolds(PAGE, 'up{job="api"}', "== 1")).toBe(true);
        expect(metricHolds(PAGE, "up", "== 1")).toBe(false);
        expect(metricHolds(PAGE, "queue_depth", "< 20")).toBe(true);
        expect(metricHolds(PAGE, "missing", "< 20")).toBe(false);
    });

    it("decides an HTTP answer", () => {
        const spec = { kind: "prometheus", jsonPath: "queue_depth", jsonExpect: "< 10" } as CheckSpec;
        const result = { kind: "http" as const, status: 200, body: PAGE, latencyMs: 3 };
        expect(evaluate(spec, result).error).toBe("metric");
    });
});

describe("gRPC health", () => {
    it("frames the request and reads SERVING only", () => {
        expect([...grpcHealthRequest("a")]).toEqual([0, 0, 0, 0, 3, 0x0a, 1, 97]);
        expect(grpcServing(Buffer.from([0, 0, 0, 0, 2, 8, 1]))).toBe(true);
        expect(grpcServing(Buffer.from([0, 0, 0, 0, 2, 8, 2]))).toBe(false);
        expect(grpcServing(Buffer.alloc(0))).toBe(false);
    });
});

describe("a group", () => {
    it("adds up by its rule, and says nothing before a member ran", () => {
        expect(groupUp("all", ["up", "down"])).toBe(false);
        expect(groupUp("any", ["up", "down"])).toBe(true);
        expect(groupUp("all", [null])).toBeNull();
    });

    it("is stored as member ids", () => {
        const member = "01900000-0000-7000-8000-000000000001";
        const parsed = checkInput.parse({ kind: "group", target: ` ${member},${member}` });
        expect(parsed).toMatchObject({ target: member, variant: "all" });
        expect(checkInput.safeParse({ kind: "group", target: "" }).success).toBe(false);
    });
});
