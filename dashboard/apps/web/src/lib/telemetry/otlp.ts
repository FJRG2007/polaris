/**
 * Reading OpenTelemetry's trace export (OTLP), in the two encodings exporters send:
 * protobuf, which is every SDK's default, and JSON.
 *
 * Both are turned into one plain shape first and read by one function, so a field means
 * the same whichever way it came. Only the fields used here are read; the wire format is
 * built for the rest to be skipped. Field numbers are those of opentelemetry-proto v1.
 */

import { headerIsSecret } from "@polaris/core";
import type { TraceSpan } from "./traces";

/** Spans read from one export, attributes per span, and characters per value. */
export const MAX_SPANS = 5000;
const MAX_ATTRIBUTES = 64;
const MAX_VALUE = 1000;
const MAX_DEPTH = 6;
const HIDDEN = "[hidden]";

export interface OtlpException {
    readonly traceId: string;
    readonly spanId: string;
    readonly type: string;
    readonly message: string;
    readonly stack: string;
    readonly at: number;
    readonly service: string;
    readonly language: string | null;
    readonly release: string | null;
    readonly environment: string | null;
    /** The span it was thrown in. */
    readonly where: string;
}

export interface OtlpRead {
    readonly spans: TraceSpan[];
    readonly exceptions: OtlpException[];
}

type Attributes = Record<string, string>;
interface RawEvent {
    readonly name: string;
    readonly at: number;
    readonly attributes: Attributes;
}
interface RawSpan {
    readonly traceId: string;
    readonly spanId: string;
    readonly parentId: string;
    readonly name: string;
    readonly kind: number;
    readonly start: number;
    readonly end: number;
    readonly attributes: Attributes;
    readonly events: readonly RawEvent[];
    readonly failed: boolean;
}
interface RawResource {
    readonly attributes: Attributes;
    readonly spans: readonly RawSpan[];
}

/** An export's spans, or null when the body is not one. */
export function readOtlpTraces(body: Buffer, contentType: string | null): OtlpRead | null {
    try {
        const json = /\bjson\b/i.test(contentType ?? "");
        return normalize(json ? fromJson(JSON.parse(body.toString("utf8"))) : fromProtobuf(body));
    } catch {
        return null;
    }
}

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const NO_ID = /^0+$/;
const DAY_MS = 86_400_000;

function normalize(resources: readonly RawResource[]): OtlpRead {
    const spans: TraceSpan[] = [];
    const exceptions: OtlpException[] = [];
    for (const resource of resources) {
        const of = (...keys: string[]) => keys.map((key) => resource.attributes[key]).find(Boolean) ?? null;
        const service = (of("service.name") ?? "").slice(0, 200);
        const release = of("service.version")?.slice(0, 200) ?? null;
        const environment = of("deployment.environment.name", "deployment.environment")?.slice(0, 200) ?? null;
        for (const raw of resource.spans) {
            if (spans.length >= MAX_SPANS) return { spans, exceptions };
            const durationMs = raw.end - raw.start;
            if (!TRACE_ID.test(raw.traceId) || NO_ID.test(raw.traceId)) continue;
            if (!SPAN_ID.test(raw.spanId) || NO_ID.test(raw.spanId)) continue;
            if (!(raw.start > 0) || !(durationMs >= 0) || durationMs > DAY_MS) continue;
            const op = opOf(raw);
            spans.push({
                traceId: raw.traceId,
                id: raw.spanId,
                parentId: SPAN_ID.test(raw.parentId) && !NO_ID.test(raw.parentId) ? raw.parentId : null,
                name: raw.name.slice(0, 300) || "span",
                op,
                service,
                release,
                environment,
                startMs: raw.start,
                durationMs,
                failed: raw.failed,
                attributes: raw.attributes
            });
            for (const event of raw.events) {
                if (event.name !== "exception") continue;
                const type = event.attributes["exception.type"] ?? "";
                const message = event.attributes["exception.message"] ?? "";
                if (!type && !message) continue;
                exceptions.push({
                    traceId: raw.traceId,
                    spanId: raw.spanId,
                    type: type || "Error",
                    message,
                    stack: event.attributes["exception.stacktrace"] ?? "",
                    at: event.at || raw.end,
                    service,
                    language: of("telemetry.sdk.language"),
                    release,
                    environment,
                    where: raw.name.slice(0, 300)
                });
            }
        }
    }
    return { spans, exceptions };
}

/** What kind of work a span was, in the words Performance already groups by. */
function opOf(span: RawSpan): string {
    const has = (...keys: string[]) => keys.some((key) => span.attributes[key] !== undefined);
    if (has("db.system", "db.system.name")) return "db";
    if (has("messaging.system")) return span.kind === 5 ? "queue.process" : "queue.publish";
    if (has("rpc.system")) return span.kind === 2 ? "rpc.server" : "rpc.client";
    if (has("http.request.method", "http.method")) return span.kind === 2 ? "http.server" : "http.client";
    return span.kind === 2 ? "server" : "";
}

function put(attributes: Attributes, key: string, value: unknown): void {
    if (!key || key.length > 200 || value === undefined || value === null || value === "") return;
    if (Object.keys(attributes).length >= MAX_ATTRIBUTES) return;
    // A stack is what an exception is for; everything else is a value to read at a glance.
    const max = key === "exception.stacktrace" ? 16_000 : MAX_VALUE;
    attributes[key] = headerIsSecret(key) ? HIDDEN : String(value).slice(0, max);
}

/** No prototype: the keys are somebody else's. */
const empty = (): Attributes => Object.create(null) as Attributes;

// --- JSON -------------------------------------------------------------------

type Json = Record<string, unknown>;
export const record = (value: unknown): Json => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {});
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const words = (value: unknown): string => (typeof value === "string" ? value : "");

function fromJson(body: unknown): RawResource[] {
    if (!Array.isArray(record(body).resourceSpans)) throw new Error("not a trace export");
    return list(record(body).resourceSpans).map((item) => ({
        attributes: jsonAttributes(record(record(item).resource).attributes),
        spans: list(record(item).scopeSpans).flatMap((scope) =>
            list(record(scope).spans).map((raw): RawSpan => {
                const span = record(raw);
                return {
                    traceId: words(span.traceId).toLowerCase(),
                    spanId: words(span.spanId).toLowerCase(),
                    parentId: words(span.parentSpanId).toLowerCase(),
                    name: words(span.name),
                    kind: jsonEnum(span.kind, SPAN_KINDS),
                    start: jsonMs(span.startTimeUnixNano),
                    end: jsonMs(span.endTimeUnixNano),
                    attributes: jsonAttributes(span.attributes),
                    events: list(span.events).map((event) => ({
                        name: words(record(event).name),
                        at: jsonMs(record(event).timeUnixNano),
                        attributes: jsonAttributes(record(event).attributes)
                    })),
                    failed: jsonEnum(record(span.status).code, STATUS_CODES) === 2
                };
            })
        )
    }));
}

const SPAN_KINDS = ["UNSPECIFIED", "INTERNAL", "SERVER", "CLIENT", "PRODUCER", "CONSUMER"].map((name) => `SPAN_KIND_${name}`);
const STATUS_CODES = ["UNSET", "OK", "ERROR"].map((name) => `STATUS_CODE_${name}`);

function jsonEnum(value: unknown, names: readonly string[]): number {
    return typeof value === "string" ? Math.max(0, names.indexOf(value)) : typeof value === "number" ? value : 0;
}

/** Nanoseconds as a decimal string (or, from some exporters, a number), in ms. */
export function jsonMs(value: unknown): number {
    if (typeof value === "number") return value / 1e6;
    if (typeof value !== "string" || !/^\d{1,20}$/.test(value)) return 0;
    return nanosToMs(BigInt(value));
}

export function nanosToMs(nanos: bigint): number {
    return Number(nanos / 1000n) / 1000;
}

export function jsonAttributes(value: unknown): Attributes {
    const found = empty();
    for (const item of list(value)) put(found, words(record(item).key), jsonValue(record(item).value, 0));
    return found;
}

function jsonValue(value: unknown, depth: number): unknown {
    const any = record(value);
    if (depth > MAX_DEPTH) return undefined;
    if (any.arrayValue) return list(record(any.arrayValue).values).map((item) => jsonValue(item, depth + 1)).join(", ");
    for (const key of ["stringValue", "boolValue", "intValue", "doubleValue"]) if (key in any) return any[key];
    return undefined;
}

// --- protobuf ---------------------------------------------------------------

/** One message's fields, in the order they came. A length-delimited one is its bytes, a
 *  fixed or variable number is a bigint. Throws on anything cut short. */
export function* fieldsOf(bytes: Buffer): Generator<{ field: number; value: Buffer | bigint }> {
    let at = 0;
    const varint = (): bigint => {
        let value = 0n;
        for (let shift = 0n; shift < 70n; shift += 7n) {
            const byte = bytes[at++];
            if (byte === undefined) throw new Error("cut short");
            value |= BigInt(byte & 0x7f) << shift;
            if (byte < 0x80) return BigInt.asUintN(64, value);
        }
        throw new Error("number too long");
    };
    while (at < bytes.length) {
        const tag = Number(varint());
        const field = Math.floor(tag / 8);
        const wire = tag % 8;
        if (field === 0) throw new Error("not a message");
        if (wire === 0) yield { field, value: varint() };
        else if (wire === 1 || wire === 5) {
            const size = wire === 1 ? 8 : 4;
            if (at + size > bytes.length) throw new Error("cut short");
            yield { field, value: wire === 1 ? bytes.readBigUInt64LE(at) : BigInt(bytes.readUInt32LE(at)) };
            at += size;
        } else if (wire === 2) {
            const size = Number(varint());
            if (at + size > bytes.length) throw new Error("cut short");
            yield { field, value: bytes.subarray(at, at + size) };
            at += size;
        } else throw new Error("unknown wire type");
    }
}

/** A packed run of variable-length numbers. */
export function packedVarints(bytes: Buffer): number[] {
    const found: number[] = [];
    let value = 0;
    let scale = 1;
    for (const byte of bytes) {
        value += (byte & 0x7f) * scale;
        scale *= 128;
        if (byte & 0x80) continue;
        found.push(value);
        if (found.length >= 2000) break;
        value = 0;
        scale = 1;
    }
    return found;
}

export const bytesOf = (value: Buffer | bigint): Buffer => {
    if (typeof value === "bigint") throw new Error("expected bytes");
    return value;
};
export const textOf = (value: Buffer | bigint): string => bytesOf(value).toString("utf8");
export const numberOf = (value: Buffer | bigint): bigint => {
    if (typeof value !== "bigint") throw new Error("expected a number");
    return value;
};

function fromProtobuf(body: Buffer): RawResource[] {
    const resources: RawResource[] = [];
    for (const { field, value } of fieldsOf(body)) {
        if (field !== 1) continue;
        let attributes = empty();
        const spans: RawSpan[] = [];
        for (const part of fieldsOf(bytesOf(value))) {
            if (part.field === 1) attributes = protoAttributes(bytesOf(part.value), 1);
            if (part.field !== 2) continue;
            for (const scoped of fieldsOf(bytesOf(part.value)))
                if (scoped.field === 2 && spans.length < MAX_SPANS) spans.push(protoSpan(bytesOf(scoped.value)));
        }
        resources.push({ attributes, spans });
    }
    return resources;
}

function protoSpan(bytes: Buffer): RawSpan {
    const span = { traceId: "", spanId: "", parentId: "", name: "", kind: 0, start: 0, end: 0, failed: false };
    const events: RawEvent[] = [];
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 1) span.traceId = bytesOf(value).toString("hex");
        else if (field === 2) span.spanId = bytesOf(value).toString("hex");
        else if (field === 4) span.parentId = bytesOf(value).toString("hex");
        else if (field === 5) span.name = textOf(value);
        else if (field === 6) span.kind = Number(numberOf(value));
        else if (field === 7) span.start = nanosToMs(numberOf(value));
        else if (field === 8) span.end = nanosToMs(numberOf(value));
        else if (field === 11 && events.length < 128) events.push(protoEvent(bytesOf(value)));
        else if (field === 15)
            for (const status of fieldsOf(bytesOf(value)))
                if (status.field === 3) span.failed = numberOf(status.value) === 2n;
    }
    return { ...span, events, attributes: protoAttributes(bytes, 9) };
}

function protoEvent(bytes: Buffer): RawEvent {
    let name = "";
    let at = 0;
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 1) at = nanosToMs(numberOf(value));
        else if (field === 2) name = textOf(value);
    }
    return { name, at, attributes: protoAttributes(bytes, 3) };
}

/** The key and value pairs a message holds under one field. */
export function protoAttributes(bytes: Buffer, under: number): Attributes {
    const found = empty();
    for (const { field, value } of fieldsOf(bytes)) {
        if (field !== under) continue;
        let key = "";
        let held: unknown;
        for (const pair of fieldsOf(bytesOf(value))) {
            if (pair.field === 1) key = textOf(pair.value);
            else if (pair.field === 2) held = protoValue(bytesOf(pair.value), 0);
        }
        put(found, key, held);
    }
    return found;
}

function protoValue(bytes: Buffer, depth: number): unknown {
    if (depth > MAX_DEPTH) return undefined;
    let found: unknown;
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 1) found = textOf(value);
        else if (field === 2) found = numberOf(value) !== 0n;
        else if (field === 3) found = BigInt.asIntN(64, numberOf(value));
        else if (field === 4) {
            const raw = Buffer.alloc(8);
            raw.writeBigUInt64LE(numberOf(value));
            found = raw.readDoubleLE();
        } else if (field === 5)
            found = [...fieldsOf(bytesOf(value))]
                .filter((item) => item.field === 1)
                .map((item) => protoValue(bytesOf(item.value), depth + 1))
                .join(", ");
    }
    return found;
}

// --- exceptions as errors ------------------------------------------------------

const JS_FRAME = /^\s*at (?:async )?(?:(.*?) \()?((?:[a-z]+:\/\/|\/|[A-Z]:\\|[\w.@-])[^()]*?):(\d+)(?::(\d+))?\)?$/;
const PY_FRAME = /^\s*File "([^"]+)", line (\d+), in (.+)$/;
const JAVA_FRAME = /^\s*at ([\w.$<>]+)\(([^:()]+)(?::(\d+))?\)$/;
const LIBRARY = /node_modules|node:|site-packages|dist-packages|\/lib\/python|^java\.|^sun\.|^jdk\./;

/** A printed stack as the frames an error is grouped and drawn by, oldest call first. */
export function framesOfStack(stack: string): { filename: string; function: string; lineno?: number; colno?: number; in_app: boolean }[] {
    const lines = stack.split("\n").slice(0, 400);
    const python = lines.some((line) => PY_FRAME.test(line));
    const frames = lines.flatMap((line) => {
        const py = PY_FRAME.exec(line);
        if (py) return [{ filename: py[1]!, function: py[3]!, lineno: Number(py[2]), in_app: !LIBRARY.test(py[1]!) }];
        const java = JAVA_FRAME.exec(line);
        if (java)
            return [{ filename: java[2]!, function: java[1]!, ...(java[3] ? { lineno: Number(java[3]) } : {}), in_app: !LIBRARY.test(java[1]!) }];
        const js = JS_FRAME.exec(line);
        if (!js) return [];
        return [{
            filename: js[2]!,
            function: js[1] || "<anonymous>",
            lineno: Number(js[3]),
            ...(js[4] ? { colno: Number(js[4]) } : {}),
            in_app: !LIBRARY.test(js[2]!)
        }];
    });
    // Python prints the oldest call first already.
    return python ? frames : frames.reverse();
}

/** An exception as the event any other client would have reported, so it becomes the
 *  same issue, found by the same search and told by the same alerts. */
export function eventOfException(exception: OtlpException): Record<string, unknown> {
    const frames = framesOfStack(exception.stack);
    return {
        timestamp: exception.at / 1000,
        level: "error",
        platform: exception.language === "nodejs" ? "node" : (exception.language ?? undefined),
        transaction: exception.where,
        server_name: exception.service || undefined,
        release: exception.release ?? undefined,
        environment: exception.environment ?? undefined,
        contexts: { trace: { trace_id: exception.traceId, span_id: exception.spanId } },
        exception: {
            values: [
                { type: exception.type, value: exception.message, ...(frames.length > 0 ? { stacktrace: { frames } } : {}) }
            ]
        }
    };
}

/** An exception passing up through several spans is recorded on each: one error. */
export function distinctExceptions(exceptions: readonly OtlpException[]): OtlpException[] {
    const seen = new Set<string>();
    return exceptions.filter((one) => {
        const key = `${one.traceId}\n${one.type}\n${one.message}`;
        return !seen.has(key) && Boolean(seen.add(key));
    });
}
