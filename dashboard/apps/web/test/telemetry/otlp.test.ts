/** Traces from OpenTelemetry exporters, in both encodings, and how one is laid out. */

import * as otlp from "@/lib/telemetry/otlp";
import { describe, expect, it } from "vitest";
import * as traces from "@/lib/telemetry/traces";
import { otlpEnv, withoutOurOtlp } from "@/lib/telemetry/otlp-env";
import { readTransaction } from "@/lib/telemetry/performance";

const TRACE = "0af7651916cd43dd8448eb211c80319c";
const ROOT = "b7ad6b7169203331";
const CHILD = "00f067aa0ba902b7";
const START = 1_798_000_000_000;
const nanos = (ms: number) => BigInt(ms) * 1_000_000n;

// The wire format, written by hand so the reader is not tested against itself.
const varint = (value: bigint | number): Buffer => {
    let left = BigInt(value);
    const bytes: number[] = [];
    do {
        const byte = Number(left & 0x7fn);
        left >>= 7n;
        bytes.push(left > 0n ? byte | 0x80 : byte);
    } while (left > 0n);
    return Buffer.from(bytes);
};
const len = (field: number, body: Buffer | string) => {
    const bytes = Buffer.from(body as string);
    return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
};
const int = (field: number, value: bigint | number) => Buffer.concat([varint(field * 8), varint(value)]);
const fixed = (field: number, value: bigint) => {
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(value);
    return Buffer.concat([varint(field * 8 + 1), bytes]);
};
const double = (field: number, value: number) => {
    const bytes = Buffer.alloc(8);
    bytes.writeDoubleLE(value);
    return Buffer.concat([varint(field * 8 + 1), bytes]);
};
const pair = (key: string, value: Buffer) => Buffer.concat([len(1, key), len(2, value)]);
const text = (value: string) => len(1, value);

const STACK = "TypeError: no card\n    at pay (/app/src/pay.ts:12:5)\n    at run (/app/node_modules/x/index.js:3:1)";
const PROTO = len(
    1,
    Buffer.concat([
        len(1, Buffer.concat([len(1, pair("service.name", text("shop"))), len(1, pair("service.version", text("1.2.0"))), len(1, pair("telemetry.sdk.language", text("nodejs")))])),
        len(
            2,
            Buffer.concat([
                len(1, len(1, "a scope, skipped")),
                len(
                    2,
                    Buffer.concat([
                        len(1, Buffer.from(TRACE, "hex")),
                        len(2, Buffer.from(ROOT, "hex")),
                        len(5, "POST /pay"),
                        int(6, 2),
                        fixed(7, nanos(START)),
                        fixed(8, nanos(START + 120) + 500_000n),
                        len(9, pair("http.request.method", text("POST"))),
                        len(9, pair("http.request.header.authorization", text("Bearer abc"))),
                        len(9, pair("retries", int(3, (1n << 64n) - 1n))),
                        len(9, pair("ratio", double(4, 0.5))),
                        len(9, pair("cached", int(2, 1))),
                        len(9, pair("tags", len(5, Buffer.concat([len(1, text("a")), len(1, text("b"))])))),
                        len(11, Buffer.concat([
                            fixed(1, nanos(START + 100)),
                            len(2, "exception"),
                            len(3, pair("exception.type", text("TypeError"))),
                            len(3, pair("exception.message", text("no card"))),
                            len(3, pair("exception.stacktrace", text(STACK)))
                        ])),
                        len(15, int(3, 2))
                    ])
                ),
                len(
                    2,
                    Buffer.concat([
                        len(1, Buffer.from(TRACE, "hex")),
                        len(2, Buffer.from(CHILD, "hex")),
                        len(4, Buffer.from(ROOT, "hex")),
                        len(5, "SELECT orders"),
                        int(6, 3),
                        fixed(7, nanos(START + 10)),
                        fixed(8, nanos(START + 40)),
                        len(9, pair("db.system", text("postgresql")))
                    ])
                )
            ])
        )
    ])
);

const attribute = (key: string, value: object) => ({ key, value });
const JSON_BODY = {
    resourceSpans: [
        {
            resource: { attributes: [attribute("service.name", { stringValue: "shop" })] },
            scopeSpans: [
                {
                    spans: [
                        {
                            traceId: TRACE.toUpperCase(),
                            spanId: ROOT,
                            name: "GET /",
                            kind: "SPAN_KIND_SERVER",
                            startTimeUnixNano: String(nanos(START)),
                            endTimeUnixNano: String(nanos(START + 5)),
                            attributes: [attribute("http.method", { stringValue: "GET" }), attribute("n", { intValue: "7" })],
                            status: { code: 1 }
                        }
                    ]
                }
            ]
        }
    ]
};

describe("an OpenTelemetry export", () => {
    it("is read from protobuf", () => {
        const { spans, exceptions } = otlp.readOtlpTraces(PROTO, "application/x-protobuf")!;
        expect(spans).toHaveLength(2);
        expect(spans[0]).toMatchObject({
            traceId: TRACE, id: ROOT, parentId: null, name: "POST /pay", op: "http.server", service: "shop",
            release: "1.2.0", startMs: START, durationMs: 120.5, failed: true
        });
        expect({ ...spans[0]!.attributes }).toEqual({
            "http.request.method": "POST", "http.request.header.authorization": "[hidden]",
            retries: "-1", ratio: "0.5", cached: "true", tags: "a, b"
        });
        expect(spans[1]).toMatchObject({ id: CHILD, parentId: ROOT, op: "db", failed: false });
        expect(exceptions).toHaveLength(1);
        expect(exceptions[0]).toMatchObject({ type: "TypeError", message: "no card", where: "POST /pay", at: START + 100 });
    });

    it("is read from JSON", () => {
        const read = otlp.readOtlpTraces(Buffer.from(JSON.stringify(JSON_BODY)), "application/json; charset=utf-8")!;
        expect(read.spans).toHaveLength(1);
        expect(read.spans[0]).toMatchObject({ traceId: TRACE, op: "http.server", durationMs: 5, failed: false });
        expect(read.spans[0]!.attributes.n).toBe("7");
    });

    it("is nothing when it is damaged, whatever the bytes", () => {
        for (let cut = 1; cut < PROTO.length; cut += 7) {
            const read = otlp.readOtlpTraces(PROTO.subarray(0, cut), "application/x-protobuf");
            expect(read === null || Array.isArray(read.spans)).toBe(true);
        }
        expect(otlp.readOtlpTraces(Buffer.from("{}"), "application/json")).toBeNull();
        expect(otlp.readOtlpTraces(Buffer.from("not json"), "application/json")).toBeNull();
        expect(otlp.readOtlpTraces(Buffer.from([0xff, 0xff, 0xff]), null)).toBeNull();
    });

    it("leaves out spans without an identity or that end before they start", () => {
        const [resource] = JSON_BODY.resourceSpans;
        const good = resource!.scopeSpans[0]!.spans[0]!;
        const bad = [{ ...good, traceId: "0".repeat(32) }, { ...good, spanId: "x" }, { ...good, endTimeUnixNano: "1" }];
        const body = { resourceSpans: [{ ...resource, scopeSpans: [{ spans: bad }] }] };
        expect(otlp.readOtlpTraces(Buffer.from(JSON.stringify(body)), "application/json")!.spans).toEqual([]);
    });
});

describe("an exception in a trace", () => {
    it("becomes the event another client would have sent, with its own code marked", () => {
        const { exceptions } = otlp.readOtlpTraces(PROTO, "application/x-protobuf")!;
        expect(otlp.eventOfException(exceptions[0]!)).toMatchObject({
            platform: "node",
            release: "1.2.0",
            contexts: { trace: { trace_id: TRACE, span_id: ROOT } },
            exception: {
                values: [
                    {
                        type: "TypeError",
                        stacktrace: {
                            frames: [
                                { function: "run", in_app: false },
                                { filename: "/app/src/pay.ts", function: "pay", lineno: 12, colno: 5, in_app: true }
                            ]
                        }
                    }
                ]
            }
        });
    });

    it("reads Python and Java stacks, oldest call first", () => {
        const python = 'Traceback (most recent call last):\n  File "/app/main.py", line 3, in main\n    pay()\n  File "/app/pay.py", line 9, in pay\nKeyError: 1';
        expect(otlp.framesOfStack(python).map((frame) => frame.function)).toEqual(["main", "pay"]);
        const java = "java.lang.X: y\n\tat com.shop.Pay.run(Pay.java:7)\n\tat java.util.List.of(List.java:1)";
        expect(otlp.framesOfStack(java)).toEqual([
            { filename: "List.java", function: "java.util.List.of", lineno: 1, in_app: false },
            { filename: "Pay.java", function: "com.shop.Pay.run", lineno: 7, in_app: true }
        ]);
    });

    it("counts once however many spans it passed through", () => {
        const { exceptions } = otlp.readOtlpTraces(PROTO, null)!;
        expect(otlp.distinctExceptions([exceptions[0]!, { ...exceptions[0]!, spanId: CHILD }])).toHaveLength(1);
        expect(otlp.distinctExceptions([exceptions[0]!, { ...exceptions[0]!, message: "other" }])).toHaveLength(2);
    });
});

describe("a trace", () => {
    const span = (id: string, parentId: string | null, startMs: number, durationMs = 10, more = {}): traces.TraceSpan => ({
        traceId: TRACE, id, parentId, name: id, op: "", service: "s", release: null, environment: null, startMs, durationMs, failed: false, attributes: {}, ...more
    });

    it("is named by where it began, or by its earliest part until that arrives", () => {
        const [whole] = traces.summarize([span("b", "a", 5, 50, { failed: true }), span("a", null, 6, 20)]);
        expect(whole).toMatchObject({ name: "a", rooted: true, startMs: 5, endMs: 55, errors: 1 });
        const [part] = traces.summarize([span("c", "x", 9), span("b", "x", 5)]);
        expect(part).toMatchObject({ name: "b", rooted: false });
    });

    it("puts each span after its caller, in the order they started", () => {
        const rows = traces.layOut([span("a", null, 0), span("c", "a", 5), span("b", "a", 2), span("d", "b", 3), span("e", "gone", 9)]);
        expect(rows.map((row) => [row.id, row.depth, row.offsetMs, row.under])).toEqual([
            ["a", 0, 0, 3], ["b", 1, 2, 1], ["d", 2, 3, 0], ["c", 1, 5, 0], ["e", 0, 9, 0]
        ]);
    });

    it("draws spans that name each other, or themselves, and one sent twice", () => {
        expect(traces.layOut([span("a", "b", 0), span("b", "a", 1), span("c", "c", 2), span("c", "c", 2)]).map((row) => row.id).sort()).toEqual(["a", "b", "c"]);
        const chain = Array.from({ length: 5000 }, (_, n) => span(`s${n}`, n ? `s${n - 1}` : null, n));
        expect(traces.layOut(chain).at(0)?.under).toBe(4999);
    });

    it("folds what is under a span, and only that", () => {
        const rows = traces.layOut([span("a", null, 0), span("b", "a", 2), span("d", "b", 3), span("c", "a", 5)]);
        expect(traces.visibleRows(rows, new Set(["b"])).map((row) => row.id)).toEqual(["a", "b", "c"]);
        expect(traces.visibleRows(rows, new Set(["a", "b"])).map((row) => row.id)).toEqual(["a"]);
    });

    it("comes from an error client's transaction as well", () => {
        const payload = {
            type: "transaction", transaction: "GET /pay", start_timestamp: START / 1000, timestamp: START / 1000 + 0.2, server_name: "web",
            contexts: { trace: { op: "http.server", trace_id: TRACE, span_id: ROOT, status: "internal_error" } },
            spans: [{ span_id: CHILD, parent_span_id: ROOT, op: "db", description: "SELECT 1", status: "ok", start_timestamp: START / 1000 + 0.05, timestamp: START / 1000 + 0.1 }]
        };
        const spans = traces.spansOfTransaction(payload, readTransaction(payload)!);
        expect(spans.map((one) => [one.id, one.parentId, one.name, one.failed])).toEqual([[ROOT, null, "GET /pay", true], [CHILD, ROOT, "SELECT 1", false]]);
        expect(Math.round(spans[1]!.startMs - START)).toBe(50);
        expect(traces.spansOfTransaction({ ...payload, contexts: {} }, readTransaction(payload)!)).toEqual([]);
    });
});

describe("how much is kept", () => {
    const spans = Array.from({ length: 1000 }, (_, n): traces.TraceSpan => ({
        traceId: `${"0".repeat(24)}${Math.floor((n / 1000) * 2 ** 32).toString(16).padStart(8, "0")}`,
        id: ROOT, parentId: null, name: "x", op: "", service: "", release: null, environment: null, startMs: 0, durationMs: 1, failed: false, attributes: {}
    }));

    it("is everything until a minute is full, then a share, and everything again once it is quiet", () => {
        const sampler = new traces.TraceSampler(1500);
        expect(sampler.take("p", spans, 0)).toHaveLength(1000);
        expect(sampler.take("p", spans, 1)).toHaveLength(1000);
        expect(sampler.take("p", spans, 2).length).toBeCloseTo(500, -1);
        expect(sampler.take("other", spans, 2)).toHaveLength(1000);
        expect(sampler.take("p", spans, 60_001).length).toBeCloseTo(500, -1);
        expect(sampler.take("p", spans, 120_001)).toHaveLength(1000);
    });

    it("is the same choice for every part of a trace", () => {
        const sampler = new traces.TraceSampler(10);
        sampler.take("p", spans, 0);
        const ids = new Set(sampler.take("p", spans.slice(0, 40), 1).map((span) => span.traceId));
        for (const span of sampler.take("p", spans.slice(0, 5), 2)) expect(ids.has(span.traceId)).toBe(true);
    });
});

describe("the address a service is given", () => {
    const endpoint = traces.otlpEndpointFor("https://abc@polaris.example/api/telemetry/123");
    it("is built from the project's own", () => {
        expect(endpoint).toBe("https://polaris.example/api/telemetry/api/123/otlp/abc");
        expect(traces.otlpEndpointFor("nonsense")).toBe("");
        expect(otlpEnv("", "production")).toEqual({});
    });
    it("gives way to an exporter of the service's own", () => {
        const ours = otlpEnv(endpoint, "my env");
        expect(ours.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT).toBe(`${endpoint}/v1/traces`);
        expect(ours.OTEL_RESOURCE_ATTRIBUTES).toBe("deployment.environment.name=my%20env");
        expect(withoutOurOtlp({ ...ours, A: "1" })).toEqual({ ...ours, A: "1" });
        const own = withoutOurOtlp({ ...ours, OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318" });
        expect(own.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT).toBeUndefined();
        const theirs = { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://x/v1/traces", OTEL_EXPORTER_OTLP_HEADERS: "a=b" };
        expect(withoutOurOtlp(theirs)).toEqual(theirs);
    });
});
