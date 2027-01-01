import { describe, expect, it } from "vitest";
import { formatMeasure, measureUnit } from "@/lib/telemetry/metric-measures";
import { stepFor, measureFor, chartSchema } from "@/lib/telemetry/metric-charts";
import {
    added,
    BUCKETS,
    bucketOf,
    quantile,
    readOtlpMetrics,
    seriesKey,
    type MetricPoint,
    type StreamState
} from "@/lib/telemetry/metrics";

// A small protobuf writer, so what is read is bytes laid out by the schema's field numbers.
const varint = (value: bigint): number[] => {
    const out: number[] = [];
    let left = BigInt.asUintN(64, value);
    do {
        const byte = Number(left & 0x7fn);
        left >>= 7n;
        out.push(left > 0n ? byte | 0x80 : byte);
    } while (left > 0n);
    return out;
};
const tag = (field: number, wire: number) => varint(BigInt(field * 8 + wire));
const len = (field: number, body: number[] | string) => {
    const bytes = typeof body === "string" ? [...Buffer.from(body)] : body;
    return [...tag(field, 2), ...varint(BigInt(bytes.length)), ...bytes];
};
const int = (field: number, value: number | bigint) => [...tag(field, 0), ...varint(BigInt(value))];
const u64 = (value: bigint) => {
    const raw = Buffer.alloc(8);
    raw.writeBigUInt64LE(BigInt.asUintN(64, value));
    return [...raw];
};
const f64 = (value: number) => {
    const raw = Buffer.alloc(8);
    raw.writeDoubleLE(value);
    return [...raw];
};
const fixed = (field: number, bytes: number[]) => [...tag(field, 1), ...bytes];
const attribute = (field: number, key: string, value: string) =>
    len(field, [...len(1, key), ...len(2, len(1, value))]);

const AT = 1_790_000_000_000;
const NS = BigInt(AT) * 1_000_000n;
const START = NS - 60_000_000_000n;

function exported(metrics: number[][]): Buffer {
    const resource = len(1, [
        ...attribute(1, "service.name", "shop"),
        ...attribute(1, "deployment.environment.name", "production"),
        ...attribute(1, "service.instance.id", "a")
    ]);
    const scope = len(2, metrics.flatMap((metric) => len(2, metric)));
    return Buffer.from(len(1, [...resource, ...scope]));
}

describe("reading a protobuf export", () => {
    it("reads levels, counters and both histograms", () => {
        const times = [...fixed(2, u64(START)), ...fixed(3, u64(NS))];
        const points = readOtlpMetrics(
            exported([
                [...len(1, "queue.size"), ...len(3, "{job}"), ...len(5, len(1, [...times, ...fixed(6, u64(-3n)), ...attribute(7, "queue", "mail")]))],
                [...len(1, "orders"), ...len(2, "Orders placed"), ...len(7, [...len(1, [...times, ...fixed(4, f64(2.5))]), ...int(2, 2), ...int(3, 1)])],
                [...len(1, "open"), ...len(7, [...len(1, [...times, ...fixed(6, u64(9n))]), ...int(2, 2)])],
                [
                    ...len(1, "http.server.request.duration"),
                    ...len(3, "s"),
                    ...len(9, [
                        ...len(1, [
                            ...times,
                            ...fixed(4, u64(10n)),
                            ...fixed(5, f64(1.5)),
                            ...len(6, [...u64(4n), ...u64(5n), ...u64(1n)]),
                            ...len(7, [...f64(0.1), ...f64(0.2)]),
                            ...fixed(11, f64(0.01)),
                            ...fixed(12, f64(0.6))
                        ]),
                        ...int(2, 1)
                    ])
                ],
                [
                    ...len(1, "sizes"),
                    ...len(10, [
                        ...len(1, [
                            ...attribute(1, "kind", "in"),
                            ...times,
                            ...fixed(4, u64(3n)),
                            ...fixed(5, f64(12)),
                            ...int(6, 0),
                            // offset 1 is zigzag 2: buckets (2, 4] and (4, 8].
                            ...len(8, [...int(1, 2), ...len(2, [...varint(2n), ...varint(1n)])])
                        ]),
                        ...int(2, 1)
                    ])
                ]
            ]),
            "application/x-protobuf"
        )!;
        const [size, orders, open, duration, sizes] = points;
        expect(size).toMatchObject({ kind: "gauge", value: -3, unit: "{job}", stream: null, atMs: AT });
        expect(size!.labels).toEqual({ service: "shop", environment: "production", queue: "mail" });
        expect(orders).toMatchObject({ kind: "sum", value: 2.5, description: "Orders placed" });
        expect(orders!.stream).toMatch(/:/);
        expect(open).toMatchObject({ kind: "gauge", value: 9, stream: null });
        expect(duration).toMatchObject({ kind: "histogram", unit: "s", min: 0.01, max: 0.6, stream: null });
        const median = quantile(duration!.counted!.hist, 0.5, 0.01, 0.6)!;
        expect(median).toBeGreaterThan(0.1);
        expect(median).toBeLessThan(0.2);
        expect(sizes!.labels.kind).toBe("in");
        expect(sizes!.counted!.hist[bucketOf(2 ** 1.5)]).toBe(2);
        expect(sizes!.counted!.hist[bucketOf(2 ** 2.5)]).toBe(1);
    });

    it("answers null for what is cut short or not an export", () => {
        const whole = exported([[...len(1, "a"), ...len(5, len(1, [...fixed(3, u64(NS)), ...fixed(4, f64(1))]))]]);
        expect(readOtlpMetrics(whole, null)).toHaveLength(1);
        expect(readOtlpMetrics(whole.subarray(0, whole.length - 3), null)).toBeNull();
        expect(readOtlpMetrics(Buffer.from('{"resourceSpans":[]}'), "application/json")).toBeNull();
    });
});

describe("reading a JSON export", () => {
    it("reads the same, with numbers as text and temporality by name", () => {
        const body = {
            resourceMetrics: [
                {
                    resource: { attributes: [{ key: "service.name", value: { stringValue: "shop" } }] },
                    scopeMetrics: [
                        {
                            metrics: [
                                {
                                    name: "orders",
                                    sum: {
                                        aggregationTemporality: "AGGREGATION_TEMPORALITY_DELTA",
                                        isMonotonic: true,
                                        dataPoints: [
                                            { asInt: "7", timeUnixNano: String(NS) },
                                            { asDouble: "NaN", timeUnixNano: String(NS) },
                                            { asInt: "1", timeUnixNano: String(NS), flags: 1 }
                                        ]
                                    }
                                },
                                {
                                    name: "took",
                                    histogram: {
                                        aggregationTemporality: 2,
                                        dataPoints: [
                                            { count: "3", sum: 30, bucketCounts: ["1", "2"], explicitBounds: [10], timeUnixNano: String(NS) }
                                        ]
                                    }
                                }
                            ]
                        }
                    ]
                }
            ]
        };
        const points = readOtlpMetrics(Buffer.from(JSON.stringify(body)), "application/json")!;
        expect(points.map((point) => [point.name, point.value, point.stream === null])).toEqual([
            ["orders", 7, true],
            ["took", 0, false]
        ]);
        expect(points[1]!.counted).toMatchObject({ count: 3, sum: 30 });
    });
});

describe("totals into what was added", () => {
    const point = (value: number, atMs: number, stream = "a:1", startMs = AT): MetricPoint => ({
        name: "n", unit: "", description: "", kind: "sum", labels: {}, atMs, startMs, stream, value, counted: null, min: null, max: null
    });
    const run = (points: MetricPoint[]) => {
        let states: StreamState[] = [];
        return points.map((one) => {
            const result = added(states, one, AT + 1000);
            states = result.states;
            return result.add?.sum ?? null;
        });
    };

    it("counts each addition once, through a repeat, a restart and a second copy", () => {
        expect(
            run([
                point(5, AT + 1),
                point(8, AT + 2),
                point(8, AT + 2),
                point(100, AT + 3, "b:1"),
                point(9, AT + 4),
                point(2, AT + 5),
                point(101, AT + 6, "b:1")
            ])
        ).toEqual([5, 3, null, 100, 1, 2, 1]);
    });

    it("does not count what happened before anybody listened", () => {
        expect(run([point(9000, AT, "a:1", AT - 86_400_000), point(9001, AT + 1, "a:1", AT - 86_400_000)])).toEqual([null, 1]);
    });

    it("subtracts a histogram bucket by bucket", () => {
        const counted = (count: number, hist: number[]) => ({ ...point(0, AT + count), kind: "histogram" as const, counted: { count, sum: count * 10, hist } });
        const first = added([], counted(2, [1, 1]), AT);
        expect(added(first.states, counted(5, [1, 4]), AT).add).toEqual({ count: 3, sum: 30, hist: [0, 3] });
    });
});

describe("percentiles", () => {
    it.each([0.00004, 0.25, 3, 870, 5_000_000_000])("finds %d within a bucket's width", (value) => {
        const hist = new Array<number>(BUCKETS.size).fill(0);
        hist[bucketOf(value)] = 10;
        const read = quantile(hist, 0.95, null, null)!;
        expect(Math.abs(read / value - 1)).toBeLessThan(0.16);
        expect(quantile(hist, 0.95, value, value)).toBe(value);
    });
    it("has none of nothing", () => expect(quantile([], 0.5, null, null)).toBeNull());
});

describe("what a chart asks", () => {
    it("names a set of labels the same in any order", () => {
        expect(seriesKey({ a: "1", b: "2" })).toBe(seriesKey({ b: "2", a: "1" }));
        expect(seriesKey({ a: "1" })).not.toBe(seriesKey({ a: "2" }));
    });
    it("draws at most about 200 points and never finer than is kept", () => {
        expect(stepFor(3_600_000, 60_000)).toBe(60_000);
        expect(stepFor(86_400_000, 60_000)).toBe(600_000);
        expect(stepFor(7 * 86_400_000, 3_600_000)).toBe(3_600_000);
        expect(stepFor(30 * 86_400_000, 3_600_000)).toBe(6 * 3_600_000);
    });
    it("falls back to what the kind can answer", () => {
        expect(measureFor("gauge", "p95")).toBe("avg");
        expect(measureFor("histogram", "p99")).toBe("p99");
    });
    it("wants a limit to be a number", () => {
        const chart = { name: "A", query: { metric: "m" } };
        expect(chartSchema.safeParse({ ...chart, alert: { when: "above", value: Number.NaN, minutes: 5 } }).success).toBe(false);
        expect(chartSchema.parse(chart)).toMatchObject({ board: "", alert: null });
    });
    it("says a value in its unit", () => {
        expect(formatMeasure(0.25, "s", "en-US")).toBe("250 ms");
        expect(formatMeasure(0.0004, "s", "en-US")).toBe("400 us");
        expect(formatMeasure(12_345, "/s", "en-US")).toBe("12.3K/s");
        expect(measureUnit("histogram", "rate", "ms")).toBe("/s");
        expect(measureUnit("sum", "total", "{order}")).toBe("");
    });
});
