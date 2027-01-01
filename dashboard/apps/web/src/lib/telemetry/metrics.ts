/**
 * An application's own metrics, read from an OpenTelemetry export (OTLP) into points that
 * all mean the same: a gauge is a value, a counter is what was added since the last point,
 * and a histogram is how many values fell where. Pure: `metric-store` keeps them.
 *
 * Exporters send counters either as what was added (delta) or as the total since the
 * process started (cumulative). A cumulative point carries `stream`, which names the
 * process that counted, so two copies of a service are never subtracted from each other.
 *
 * Field numbers are those of opentelemetry-proto v1.
 */

import * as otlp from "./otlp";
import { createHash } from "node:crypto";
import type { MetricKind } from "./metric-measures";

/** Points read from one export, and labels kept of each. */
export const MAX_POINTS = 5000;
const MAX_LABELS = 24;
const MAX_LABEL_VALUE = 200;

export interface Counted {
    readonly count: number;
    readonly sum: number;
    readonly hist: readonly number[];
}

export interface MetricPoint {
    readonly name: string;
    readonly unit: string;
    readonly description: string;
    readonly kind: MetricKind;
    readonly labels: Readonly<Record<string, string>>;
    readonly atMs: number;
    /** When this count began, 0 when it was not said. */
    readonly startMs: number;
    /** Who counted it, for a total since the start; null for what was added. */
    readonly stream: string | null;
    readonly value: number;
    /** A histogram's, null for the rest. */
    readonly counted: Counted | null;
    readonly min: number | null;
    readonly max: number | null;
}

// --- where a value falls ----------------------------------------------------

/** Logarithmic buckets from a millionth to about 10^12, each 30% wider than the last, so
 *  seconds, milliseconds and bytes all fit and a percentile is right within about 14%. */
export const BUCKETS = { size: 160, growth: 1.3, floor: 1e-6 } as const;
const LOG_GROWTH = Math.log(BUCKETS.growth);

export function bucketOf(value: number): number {
    if (!(value > BUCKETS.floor)) return 0;
    const at = Math.floor(Math.log(value / BUCKETS.floor) / LOG_GROWTH);
    return Math.min(BUCKETS.size - 1, at);
}

/** The value at quantile `q` of counts per bucket, held between the ends seen. */
export function quantile(
    counts: readonly number[],
    q: number,
    min: number | null,
    max: number | null
): number | null {
    const total = counts.reduce((sum, count) => sum + count, 0);
    if (!(total > 0)) return null;
    const rank = Math.max(1, Math.ceil(q * total));
    let seen = 0;
    let at = 0;
    for (; at < counts.length - 1; at++) {
        seen += counts[at] ?? 0;
        if (seen >= rank) break;
    }
    const value = at === 0 ? 0 : BUCKETS.floor * BUCKETS.growth ** (at + 0.5);
    return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, value));
}

/** Counts between explicit bounds as counts per bucket: each at the middle of its two. */
function fromBounds(bounds: readonly number[], counts: readonly number[]): number[] {
    const hist = new Array<number>(BUCKETS.size).fill(0);
    counts.forEach((count, at) => {
        if (!(count > 0)) return;
        const low = bounds[at - 1];
        const high = bounds[at];
        const middle =
            low === undefined
                ? (high ?? 0) / 2
                : high === undefined
                  ? low
                  : low > 0
                    ? Math.sqrt(low * high)
                    : (low + high) / 2;
        hist[bucketOf(middle)]! += count;
    });
    return hist;
}

/** Counts of an exponential histogram, whose bucket `i` begins at 2^(i * 2^-scale). */
function fromExponential(scale: number, offset: number, counts: readonly number[], zero: number): number[] {
    const hist = new Array<number>(BUCKETS.size).fill(0);
    hist[0]! += zero;
    counts.forEach((count, at) => {
        if (count > 0) hist[bucketOf(2 ** ((offset + at + 0.5) * 2 ** -scale))]! += count;
    });
    return hist;
}

// --- one shape for both encodings --------------------------------------------

interface RawPoint {
    readonly attributes: Record<string, string>;
    readonly at: number;
    readonly start: number;
    readonly none: boolean;
    readonly value: number;
    readonly counted: Counted | null;
    readonly min: number | null;
    readonly max: number | null;
}
interface RawMetric {
    readonly name: string;
    readonly description: string;
    readonly unit: string;
    readonly kind: MetricKind;
    readonly cumulative: boolean;
    readonly monotonic: boolean;
    readonly points: readonly RawPoint[];
}
interface RawResource {
    readonly attributes: Record<string, string>;
    readonly metrics: readonly RawMetric[];
}

/** An export's points, or null when the body is not one. */
export function readOtlpMetrics(body: Buffer, contentType: string | null): MetricPoint[] | null {
    try {
        const json = /\bjson\b/i.test(contentType ?? "") || body[0] === 0x7b;
        return normalize(json ? fromJson(JSON.parse(body.toString("utf8"))) : fromProtobuf(body));
    } catch {
        return null;
    }
}

function normalize(resources: readonly RawResource[]): MetricPoint[] {
    const found: MetricPoint[] = [];
    for (const resource of resources) {
        const of = (...keys: string[]) => keys.map((key) => resource.attributes[key]).find(Boolean);
        const shared: [string, string | undefined][] = [
            ["service", of("service.name")],
            ["environment", of("deployment.environment.name", "deployment.environment")]
        ];
        const who = createHash("sha256")
            .update(JSON.stringify(Object.entries(resource.attributes).sort(([a], [b]) => (a < b ? -1 : 1))))
            .digest("base64url")
            .slice(0, 16);
        for (const metric of resource.metrics) {
            const name = metric.name.trim().slice(0, 200);
            if (!name) continue;
            // What goes up and down is a level, however it was sent.
            const kind =
                metric.kind === "sum" && metric.cumulative && !metric.monotonic ? "gauge" : metric.kind;
            for (const point of metric.points) {
                if (found.length >= MAX_POINTS) return found;
                const numbers = [point.value, point.counted?.sum ?? 0, point.counted?.count ?? 0];
                if (point.none || !(point.at > 0) || !numbers.every(Number.isFinite)) continue;
                const labels = Object.create(null) as Record<string, string>;
                const pairs = [...shared, ...Object.entries(point.attributes)];
                for (const [key, value] of pairs)
                    if (value && Object.keys(labels).length < MAX_LABELS)
                        labels[key] = value.slice(0, MAX_LABEL_VALUE);
                found.push({
                    name,
                    unit: metric.unit.slice(0, 40),
                    description: metric.description.slice(0, 500),
                    kind,
                    labels,
                    atMs: point.at,
                    startMs: point.start,
                    stream:
                        kind !== "gauge" && metric.cumulative ? `${who}:${Math.round(point.start)}` : null,
                    value: point.value,
                    counted: point.counted,
                    min: point.min,
                    max: point.max
                });
            }
        }
    }
    return found;
}

/** The name a set of labels is kept under. */
export function seriesKey(labels: Readonly<Record<string, string>>): string {
    const pairs = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return createHash("sha256").update(JSON.stringify(pairs)).digest("base64url");
}

// --- JSON -------------------------------------------------------------------

const { record, list, words } = otlp;
/** A number, or one as text: 64-bit ones travel that way. */
const num = (value: unknown): number =>
    typeof value === "number" ? value : typeof value === "string" && value !== "" ? Number(value) : 0;
const maybe = (value: unknown): number | null =>
    value === undefined || value === null || !Number.isFinite(num(value)) ? null : num(value);
const cumulativeIn = (value: unknown): boolean =>
    value === 2 || value === "AGGREGATION_TEMPORALITY_CUMULATIVE";

function fromJson(body: unknown): RawResource[] {
    if (!Array.isArray(record(body).resourceMetrics)) throw new Error("not a metric export");
    return list(record(body).resourceMetrics).map((item) => ({
        attributes: otlp.jsonAttributes(record(record(item).resource).attributes),
        metrics: list(record(item).scopeMetrics)
            .flatMap((scope) => list(record(scope).metrics))
            .flatMap((raw): RawMetric[] => {
                const metric = record(raw);
                const about = {
                    name: words(metric.name),
                    description: words(metric.description),
                    unit: words(metric.unit)
                };
                for (const [key, kind] of JSON_KINDS) {
                    if (!metric[key]) continue;
                    const data = record(metric[key]);
                    return [
                        {
                            ...about,
                            kind,
                            cumulative: cumulativeIn(data.aggregationTemporality),
                            monotonic: data.isMonotonic === true,
                            points: list(data.dataPoints).map((point) => jsonPoint(record(point), key))
                        }
                    ];
                }
                return [];
            })
    }));
}

const JSON_KINDS = [
    ["gauge", "gauge"],
    ["sum", "sum"],
    ["histogram", "histogram"],
    ["exponentialHistogram", "histogram"]
] as const;

function jsonPoint(point: Record<string, unknown>, kind: string): RawPoint {
    const base = {
        attributes: otlp.jsonAttributes(point.attributes),
        at: otlp.jsonMs(point.timeUnixNano),
        start: otlp.jsonMs(point.startTimeUnixNano),
        none: num(point.flags) % 2 === 1,
        min: maybe(point.min),
        max: maybe(point.max)
    };
    if (kind === "gauge" || kind === "sum")
        return { ...base, value: num(point.asDouble ?? point.asInt), counted: null };
    const counts = (value: unknown) => list(value).slice(0, 2000).map(num);
    const positive = record(point.positive);
    return {
        ...base,
        value: 0,
        counted: {
            count: num(point.count),
            sum: num(point.sum),
            hist:
                kind === "histogram"
                    ? fromBounds(counts(point.explicitBounds), counts(point.bucketCounts))
                    : fromExponential(
                          num(point.scale),
                          num(positive.offset),
                          counts(positive.bucketCounts),
                          num(point.zeroCount)
                      )
        }
    };
}

// --- protobuf ---------------------------------------------------------------

const { fieldsOf, bytesOf, textOf, numberOf } = otlp;
type Held = Buffer | bigint;

const whole = (value: Held): number => Number(numberOf(value));
const signed = (value: Held): number => Number(BigInt.asIntN(64, numberOf(value)));
function real(value: Held): number {
    const raw = Buffer.alloc(8);
    raw.writeBigUInt64LE(numberOf(value));
    return raw.readDoubleLE();
}
/** sint32: 0, -1, 1, -2... as 0, 1, 2, 3... */
function zigzag(value: Held): number {
    const raw = whole(value);
    return raw % 2 === 0 ? raw / 2 : -(raw + 1) / 2;
}

/** A repeated number, which arrives packed into one field or as a field each. */
function eachFixed(value: Held, read: (one: bigint) => number): number[] {
    if (typeof value === "bigint") return [read(value)];
    return Array.from({ length: Math.min(2000, Math.floor(value.length / 8)) }, (_, at) =>
        read(value.readBigUInt64LE(at * 8))
    );
}

const PROTO_KINDS: Readonly<Record<number, MetricKind>> = {
    5: "gauge",
    7: "sum",
    9: "histogram",
    10: "histogram"
};

function fromProtobuf(body: Buffer): RawResource[] {
    const resources: RawResource[] = [];
    let points = 0;
    for (const { field, value } of fieldsOf(body)) {
        if (field !== 1) continue;
        let attributes: Record<string, string> = {};
        const metrics: RawMetric[] = [];
        for (const part of fieldsOf(bytesOf(value))) {
            if (part.field === 1) attributes = otlp.protoAttributes(bytesOf(part.value), 1);
            if (part.field !== 2) continue;
            for (const scoped of fieldsOf(bytesOf(part.value))) {
                if (scoped.field !== 2 || points >= MAX_POINTS) continue;
                const metric = protoMetric(bytesOf(scoped.value));
                if (!metric) continue;
                points += metric.points.length;
                metrics.push(metric);
            }
        }
        resources.push({ attributes, metrics });
    }
    return resources;
}

function protoMetric(bytes: Buffer): RawMetric | null {
    const about = { name: "", description: "", unit: "" };
    let read: Omit<RawMetric, "name" | "description" | "unit"> | null = null;
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 1) about.name = textOf(value);
        else if (field === 2) about.description = textOf(value);
        else if (field === 3) about.unit = textOf(value);
        const kind = PROTO_KINDS[field];
        if (!kind) continue;
        const points: RawPoint[] = [];
        let cumulative = false;
        let monotonic = false;
        for (const part of fieldsOf(bytesOf(value))) {
            if (part.field === 1 && points.length < MAX_POINTS)
                points.push(
                    field === 10
                        ? exponentialPoint(bytesOf(part.value))
                        : field === 9
                          ? histogramPoint(bytesOf(part.value))
                          : numberPoint(bytesOf(part.value))
                );
            else if (part.field === 2) cumulative = whole(part.value) === 2;
            else if (part.field === 3) monotonic = numberOf(part.value) !== 0n;
        }
        read = { kind, cumulative, monotonic, points };
    }
    return read && { ...about, ...read };
}

const nanos = (value: Held): number => otlp.nanosToMs(numberOf(value));

function numberPoint(bytes: Buffer): RawPoint {
    const point = { at: 0, start: 0, none: false, value: 0 };
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 2) point.start = nanos(value);
        else if (field === 3) point.at = nanos(value);
        else if (field === 4) point.value = real(value);
        else if (field === 6) point.value = signed(value);
        else if (field === 8) point.none = whole(value) % 2 === 1;
    }
    return { ...point, attributes: otlp.protoAttributes(bytes, 7), counted: null, min: null, max: null };
}

function histogramPoint(bytes: Buffer): RawPoint {
    const point = { at: 0, start: 0, none: false, min: null as number | null, max: null as number | null };
    let count = 0;
    let sum = 0;
    const counts: number[] = [];
    const bounds: number[] = [];
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 2) point.start = nanos(value);
        else if (field === 3) point.at = nanos(value);
        else if (field === 4) count = whole(value);
        else if (field === 5) sum = real(value);
        else if (field === 6) counts.push(...eachFixed(value, Number));
        else if (field === 7) bounds.push(...eachFixed(value, real));
        else if (field === 10) point.none = whole(value) % 2 === 1;
        else if (field === 11) point.min = real(value);
        else if (field === 12) point.max = real(value);
    }
    const counted = { count, sum, hist: fromBounds(bounds, counts) };
    return { ...point, value: 0, counted, attributes: otlp.protoAttributes(bytes, 9) };
}

function exponentialPoint(bytes: Buffer): RawPoint {
    const point = { at: 0, start: 0, none: false, min: null as number | null, max: null as number | null };
    let count = 0;
    let sum = 0;
    let scale = 0;
    let zero = 0;
    let offset = 0;
    const counts: number[] = [];
    for (const { field, value } of fieldsOf(bytes)) {
        if (field === 2) point.start = nanos(value);
        else if (field === 3) point.at = nanos(value);
        else if (field === 4) count = whole(value);
        else if (field === 5) sum = real(value);
        else if (field === 6) scale = zigzag(value);
        else if (field === 7) zero = whole(value);
        else if (field === 10) point.none = whole(value) % 2 === 1;
        else if (field === 12) point.min = real(value);
        else if (field === 13) point.max = real(value);
        else if (field === 8)
            for (const part of fieldsOf(bytesOf(value))) {
                if (part.field === 1) offset = zigzag(part.value);
                else if (part.field === 2 && counts.length < 2000)
                    counts.push(
                        ...(typeof part.value === "bigint" ? [Number(part.value)] : otlp.packedVarints(part.value))
                    );
            }
    }
    const counted = { count, sum, hist: fromExponential(scale, offset, counts, zero) };
    return { ...point, value: 0, counted, attributes: otlp.protoAttributes(bytes, 1) };
}

// --- totals into what was added --------------------------------------------------

/** What a series remembers of each process that counts towards it. */
export interface StreamState {
    readonly stream: string;
    readonly atMs: number;
    readonly count: number;
    readonly sum: number;
    readonly hist: readonly number[] | null;
}

/** Processes remembered per series; past this the ones longest quiet are forgotten. */
const MAX_STREAMS = 32;
/** A process first heard of within this of its start is counted from zero. */
const FRESH_MS = 15 * 60_000;

/** One cumulative point as what was added since the last one from the same process, and
 *  what to remember. Null for one already counted: exporters send again what they are not
 *  sure arrived. */
export function added(
    states: readonly StreamState[],
    point: MetricPoint,
    nowMs: number
): { readonly add: Counted | null; readonly states: StreamState[] } {
    const now: Counted = point.counted ?? { count: 1, sum: point.value, hist: [] };
    const held = states.find((one) => one.stream === point.stream);
    if (held && point.atMs <= held.atMs) return { add: null, states: [...states] };
    const next = [
        {
            stream: point.stream!,
            atMs: point.atMs,
            count: now.count,
            sum: now.sum,
            hist: point.counted ? now.hist : null
        },
        ...states.filter((one) => one !== held)
    ]
        .sort((a, b) => b.atMs - a.atMs)
        .slice(0, MAX_STREAMS);
    const counter = point.counted === null;
    // Counting since before anybody listened: the first total only marks where to start.
    if (!held && !(point.startMs > nowMs - FRESH_MS)) return { add: null, states: next };
    // A total that went down began again.
    const again = !held || (counter ? now.sum < held.sum : now.count < held.count);
    if (again) return { add: now, states: next };
    return {
        add: {
            count: counter ? 1 : now.count - held.count,
            sum: now.sum - held.sum,
            hist: now.hist.map((count, at) => Math.max(0, count - (held.hist?.[at] ?? 0)))
        },
        states: next
    };
}
