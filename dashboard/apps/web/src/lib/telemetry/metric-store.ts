/**
 * An application's metrics as they are kept: a row per metric, one per set of labels, and
 * for each of those what happened in every minute and every hour. Minutes answer the last
 * two days and hours the last year, and both are written as points arrive, so nothing has
 * to be folded later and a chart reads one of them.
 */

import { z } from "zod";
import * as metrics from "./metrics";
import * as charts from "./metric-charts";
import { measureUnit, type MetricKind } from "./metric-measures";
import { Prisma, prisma } from "@polaris/db";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MINUTES_KEPT_MS = 2 * DAY;
const HOURS_KEPT_MS = 400 * DAY;
/** Sets of labels one metric may have. A label holding a user's id would otherwise make a
 *  series per visitor; the metric says when it had more. */
export const MAX_SERIES = 1000;
export const MAX_METRICS = 2000;
export const METRIC_PAGE = 100;
/** Lines one chart draws: past these a color no longer tells them apart. */
const MAX_LINES = 10;
const PRUNE_BATCH = 20_000;

/** An instant as its UTC wall clock, whatever zone the database's session is in. */
const utc = (ms: number) => Prisma.sql`${new Date(ms).toISOString().slice(0, -1)}::text::timestamp`;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Bucket {
    readonly seriesId: string;
    readonly grain: number;
    readonly at: number;
    count: number;
    sum: number;
    min: number | null;
    max: number | null;
    hist: readonly number[] | null;
}

/** Keep these points. Never throws: a report's answer does not depend on it. */
export async function recordMetrics(
    projectId: string,
    points: readonly metrics.MetricPoint[],
    now: Date = new Date()
): Promise<void> {
    if (points.length === 0) return;
    try {
        const held = await metricRows(projectId, points, now);
        const wanted = new Map<string, { metricId: string; key: string; points: metrics.MetricPoint[] }>();
        for (const point of points) {
            const metric = held.get(point.name);
            // A name already kept as another kind: its numbers would not mean the same.
            if (!metric || metric.kind !== point.kind) continue;
            const key = metrics.seriesKey(point.labels);
            const id = `${metric.id} ${key}`;
            const entry = wanted.get(id) ?? { metricId: metric.id, key, points: [] };
            entry.points.push(point);
            wanted.set(id, entry);
        }
        const allowed = await withinLimit([...wanted.values()]);
        if (allowed.length > 0) await store(allowed, now.getTime());
    } catch (error) {
        console.error("polaris: could not store an application's metrics:", error);
    }
}

async function metricRows(projectId: string, points: readonly metrics.MetricPoint[], now: Date) {
    const named = new Map(points.map((point) => [point.name, point]));
    const known = await prisma.telemetryMetric.findMany({
        where: { projectId, name: { in: [...named.keys()] } },
        select: { id: true, name: true, kind: true }
    });
    const fresh = [...named.values()].filter((one) => !known.some((row) => row.name === one.name));
    if (fresh.length > 0 && (await prisma.telemetryMetric.count({ where: { projectId } })) < MAX_METRICS) {
        await prisma.telemetryMetric.createMany({
            data: fresh.map(({ name, unit, description, kind }) => ({
                projectId,
                name,
                unit,
                description,
                kind,
                lastSeen: now
            })),
            skipDuplicates: true
        });
        const names = fresh.map((one) => one.name);
        known.push(
            ...(await prisma.telemetryMetric.findMany({
                where: { projectId, name: { in: names } },
                select: { id: true, name: true, kind: true }
            }))
        );
    }
    // Every few minutes is enough for "last seen", and spares a write per export.
    await prisma.telemetryMetric.updateMany({
        where: {
            id: { in: known.map((row) => row.id) },
            lastSeen: { lt: new Date(now.getTime() - 5 * MINUTE) }
        },
        data: { lastSeen: now }
    });
    return new Map(known.map((row) => [row.name, row]));
}

type Wanted = {
    readonly metricId: string;
    readonly key: string;
    readonly points: readonly metrics.MetricPoint[];
};

/** Everything already kept, and new sets of labels while their metric has room. */
async function withinLimit(wanted: readonly Wanted[]): Promise<Wanted[]> {
    const metricIds = [...new Set(wanted.map((one) => one.metricId))];
    const known = new Set(
        (
            await prisma.telemetryMetricSeries.findMany({
                where: { metricId: { in: metricIds }, key: { in: wanted.map((one) => one.key) } },
                select: { metricId: true, key: true }
            })
        ).map((row) => `${row.metricId} ${row.key}`)
    );
    const isKnown = (one: Wanted) => known.has(`${one.metricId} ${one.key}`);
    const growing = [...new Set(wanted.filter((one) => !isKnown(one)).map((one) => one.metricId))];
    if (growing.length === 0) return [...wanted];
    const counts = await prisma.telemetryMetricSeries.groupBy({
        by: ["metricId"],
        where: { metricId: { in: growing } },
        _count: { _all: true }
    });
    const room = new Map(growing.map((id) => [id, MAX_SERIES]));
    for (const row of counts) room.set(row.metricId, MAX_SERIES - row._count._all);
    const full = new Set<string>();
    const kept = wanted.filter((one) => {
        if (isKnown(one)) return true;
        const left = room.get(one.metricId) ?? 0;
        if (left <= 0) {
            full.add(one.metricId);
            return false;
        }
        room.set(one.metricId, left - 1);
        return true;
    });
    if (full.size > 0)
        await prisma.telemetryMetric.updateMany({
            where: { id: { in: [...full] }, overflowed: false },
            data: { overflowed: true }
        });
    return kept;
}

/** The series are locked in one order while their totals are turned into what was added,
 *  so two exports at once count each addition once and never wait on each other. */
async function store(wanted: readonly Wanted[], nowMs: number): Promise<void> {
    const sorted = [...wanted].sort((a, b) => byText(a.metricId, b.metricId) || byText(a.key, b.key));
    await prisma.$transaction(
        async (tx) => {
            const rows = await tx.$queryRaw<
                { id: string; metricId: string; key: string; streams: metrics.StreamState[] }[]
            >`
                INSERT INTO "TelemetryMetricSeries" ("id", "metricId", "key", "labels", "lastSeen")
                VALUES ${Prisma.join(
                    sorted.map(
                        (one) =>
                            Prisma.sql`(gen_random_uuid(), ${one.metricId}::uuid, ${one.key}, ${JSON.stringify(one.points[0]!.labels)}::text::jsonb, ${utc(nowMs)})`
                    )
                )}
                ON CONFLICT ("metricId", "key") DO UPDATE SET "lastSeen" = EXCLUDED."lastSeen"
                RETURNING "id", "metricId", "key", "streams"`;
            const found = new Map(rows.map((row) => [`${row.metricId} ${row.key}`, row]));
            const buckets = new Map<string, Bucket>();
            const remembered: { id: string; streams: metrics.StreamState[] }[] = [];
            for (const one of sorted) {
                const row = found.get(`${one.metricId} ${one.key}`);
                if (!row) continue;
                let streams = row.streams;
                for (const point of [...one.points].sort((a, b) => a.atMs - b.atMs)) {
                    let add: metrics.Counted | null = point.counted ?? { count: 1, sum: point.value, hist: [] };
                    if (point.stream) ({ add, states: streams } = metrics.added(streams, point, nowMs));
                    if (add) into(buckets, row.id, point, add, nowMs);
                }
                if (streams !== row.streams) remembered.push({ id: row.id, streams });
            }
            if (remembered.length > 0)
                await tx.$executeRaw`
                    UPDATE "TelemetryMetricSeries" AS s SET "streams" = v.streams
                    FROM (VALUES ${Prisma.join(
                        remembered.map(
                            (one) => Prisma.sql`(${one.id}::uuid, ${JSON.stringify(one.streams)}::text::jsonb)`
                        )
                    )}) AS v(id, streams)
                    WHERE s."id" = v.id`;
            const writes = [...buckets.entries()].sort(([a], [b]) => byText(a, b)).map(([, one]) => one);
            for (let at = 0; at < writes.length; at += 1000) await addBuckets(tx, writes.slice(at, at + 1000));
        },
        { timeout: 30_000 }
    );
}

function into(
    buckets: Map<string, Bucket>,
    seriesId: string,
    point: metrics.MetricPoint,
    add: metrics.Counted,
    nowMs: number
): void {
    // A clock an hour out would write where nothing looks, or where it was cleared.
    const at = Math.abs(nowMs - point.atMs) > HOUR ? nowMs : point.atMs;
    // The ends of a total are of its whole life, not of what was added to it.
    const ends = point.counted
        ? point.stream
            ? [null, null]
            : [point.min, point.max]
        : [add.sum, add.sum];
    for (const [grain, size] of [
        [1, MINUTE],
        [60, HOUR]
    ] as const) {
        const start = Math.floor(at / size) * size;
        const key = `${seriesId} ${grain} ${start}`;
        const held = buckets.get(key);
        const hist = point.counted ? add.hist : null;
        if (!held) {
            buckets.set(key, {
                seriesId,
                grain,
                at: start,
                count: add.count,
                sum: add.sum,
                min: ends[0]!,
                max: ends[1]!,
                hist
            });
            continue;
        }
        held.count += add.count;
        held.sum += add.sum;
        held.min = least(held.min, ends[0]!, Math.min);
        held.max = least(held.max, ends[1]!, Math.max);
        if (hist) held.hist = hist.map((count, index) => count + (held.hist?.[index] ?? 0));
    }
}

const least = (a: number | null, b: number | null, pick: (a: number, b: number) => number) =>
    a === null ? b : b === null ? a : pick(a, b);

async function addBuckets(tx: Prisma.TransactionClient, rows: readonly Bucket[]): Promise<void> {
    const values = rows.map(
        (row) =>
            Prisma.sql`(${row.seriesId}::uuid, ${row.grain}, ${utc(row.at)}, ${row.count}::float8, ${row.sum}::float8, ${row.min}::float8, ${row.max}::float8, ${row.hist ? row.hist.map(Math.round) : []}::int8[])`
    );
    await tx.$executeRaw`
        INSERT INTO "TelemetryMetricPoint" AS p ("seriesId", "grain", "at", "count", "sum", "min", "max", "hist")
        VALUES ${Prisma.join(values)}
        ON CONFLICT ("seriesId", "grain", "at") DO UPDATE SET
            "count" = p."count" + EXCLUDED."count",
            "sum" = p."sum" + EXCLUDED."sum",
            "min" = LEAST(p."min", EXCLUDED."min"),
            "max" = GREATEST(p."max", EXCLUDED."max"),
            "hist" = CASE WHEN cardinality(EXCLUDED."hist") = 0 THEN p."hist" ELSE ARRAY(
                SELECT COALESCE(a.v, 0) + COALESCE(b.v, 0)
                FROM unnest(p."hist") WITH ORDINALITY AS a(v, i)
                FULL JOIN unnest(EXCLUDED."hist") WITH ORDINALITY AS b(v, i) ON a.i = b.i
                ORDER BY COALESCE(a.i, b.i)
            ) END`;
}

// --- reading ----------------------------------------------------------------------

export const metricsPageSchema = z.object({
    projectId: z.string().uuid(),
    cursor: z.string().max(200).nullable().default(null),
    query: z.string().trim().max(200).default("")
});

const METRIC = {
    id: true,
    name: true,
    unit: true,
    description: true,
    kind: true,
    overflowed: true,
    lastSeen: true
} as const;
type StoredMetric = Prisma.TelemetryMetricGetPayload<{ select: typeof METRIC }>;
export type MetricRow = Omit<StoredMetric, "lastSeen" | "kind"> & {
    readonly kind: MetricKind;
    readonly lastSeen: string;
};
const sent = (row: StoredMetric): MetricRow => ({
    ...row,
    kind: row.kind as MetricKind,
    lastSeen: row.lastSeen.toISOString()
});

export async function listMetrics(
    input: z.output<typeof metricsPageSchema>
): Promise<{ items: MetricRow[]; next: string | null }> {
    const rows = await prisma.telemetryMetric.findMany({
        where: {
            projectId: input.projectId,
            name: {
                ...(input.query ? { contains: input.query, mode: "insensitive" as const } : {}),
                ...(input.cursor ? { gt: input.cursor } : {})
            }
        },
        orderBy: { name: "asc" },
        take: METRIC_PAGE + 1,
        select: METRIC
    });
    const items = rows.slice(0, METRIC_PAGE).map(sent);
    return { items, next: rows.length > METRIC_PAGE ? items.at(-1)!.name : null };
}

export interface MetricDetail extends MetricRow {
    /** What it can be split and narrowed by, with the values seen. */
    readonly labels: readonly { readonly key: string; readonly values: readonly string[] }[];
}

/** One metric of a project by its name, which is what a kept chart and a link hold. */
export async function readMetric(projectId: string, name: string): Promise<MetricDetail | null> {
    const row = await prisma.telemetryMetric.findUnique({
        where: { projectId_name: { projectId, name } },
        select: METRIC
    });
    if (!row) return null;
    const labels = await prisma.$queryRaw<{ key: string; values: string[] }[]>`
        SELECT l.key, (array_agg(DISTINCT l.value ORDER BY l.value))[1:${MAX_SERIES}] AS "values"
        FROM "TelemetryMetricSeries" s, jsonb_each_text(s."labels") AS l(key, value)
        WHERE s."metricId" = ${row.id}::uuid
        GROUP BY l.key ORDER BY l.key`;
    return { ...sent(row), labels };
}

export interface MetricLine {
    readonly label: string;
    readonly points: readonly { readonly t: number; readonly v: number | null }[];
}
export interface MetricAnswer {
    readonly unit: string;
    readonly from: number;
    readonly to: number;
    readonly lines: readonly MetricLine[];
    /** Lines there were, when more than are drawn. */
    readonly of: number;
}

interface Row {
    readonly g: string;
    readonly t: number;
    readonly value: number | null;
    readonly count: number;
    readonly sum: number;
    readonly min: number | null;
    readonly max: number | null;
    readonly groups: number;
}

/** What a chart asks, over a window. Null when the project has no such metric. */
export async function queryMetric(
    projectId: string,
    query: charts.ChartQuery,
    window: { readonly from: number; readonly to: number },
    /** One number for the whole window rather than a line, for a warning. */
    whole = false
): Promise<MetricAnswer | null> {
    const metric = await prisma.telemetryMetric.findUnique({
        where: { projectId_name: { projectId, name: query.metric } },
        select: { id: true, kind: true, unit: true }
    });
    if (!metric) return null;
    const kind = metric.kind as MetricKind;
    const measure = charts.measureFor(kind, query.measure);
    const span = Math.max(MINUTE, window.to - window.from);
    const grain = span <= DAY && window.from > Date.now() - MINUTES_KEPT_MS ? 1 : 60;
    const step = whole ? span : charts.stepFor(span, grain * MINUTE);
    const from = whole ? window.from : Math.floor(window.from / step) * step;
    // Which bucket of the chart a stored one falls in, counted from the chart's start.
    const slot = whole
        ? Prisma.sql`0::int`
        : Prisma.sql`floor((extract(epoch FROM p."at") * 1000 - ${from}::float8) / ${step}::float8)::int`;
    const group = query.by ? Prisma.sql`COALESCE(s."labels" ->> ${query.by}::text, '')` : Prisma.sql`''::text`;
    const where = Prisma.join(
        [
            Prisma.sql`s."metricId" = ${metric.id}::uuid`,
            Prisma.sql`p."grain" = ${grain}`,
            Prisma.sql`p."at" >= ${utc(Math.floor(from / (grain * MINUTE)) * grain * MINUTE)}`,
            Prisma.sql`p."at" < ${utc(window.to)}`,
            ...query.where.map((one) => Prisma.sql`s."labels" ->> ${one.label}::text = ${one.value}::text`)
        ],
        " AND "
    );
    const across = { avg: "avg", sum: "sum", min: "min", max: "max" }[
        kind === "gauge" ? (measure as "avg") : "sum"
    ];
    // A level is averaged within each copy first, so one that reports more often does not
    // weigh more; what is counted is added up.
    const rows = await prisma.$queryRaw<Row[]>`
        WITH each AS (
            SELECT ${group} AS g, s."id", ${slot} AS t, sum(p."count") AS count, sum(p."sum") AS sum,
                   min(p."min") AS min, max(p."max") AS max
            FROM "TelemetryMetricSeries" s JOIN "TelemetryMetricPoint" p ON p."seriesId" = s."id"
            WHERE ${where}
            GROUP BY 1, 2, 3
        ), top AS (
            SELECT g, count(*) OVER () AS groups FROM each GROUP BY g
            ORDER BY ${Prisma.raw({ gauge: "max(max)", sum: "sum(sum)", histogram: "sum(count)" }[kind])} DESC NULLS LAST, g
            LIMIT ${MAX_LINES}
        )
        SELECT each.g, each.t, ${Prisma.raw(across === "min" ? "min(min)" : across === "max" ? "max(max)" : `${across}(sum / NULLIF(count, 0))`)}::float8 AS value,
               sum(count)::float8 AS count, sum(sum)::float8 AS sum, min(min)::float8 AS min, max(max)::float8 AS max,
               max(top.groups)::int AS groups
        FROM each JOIN top ON top.g = each.g
        GROUP BY 1, 2 ORDER BY 1, 2`;

    const share = { p50: 0.5, p95: 0.95, p99: 0.99 }[measure as string];
    const hists = new Map<string, number[]>();
    if (share !== undefined && rows.length > 0) {
        const lines = [...new Set(rows.map((row) => row.g))];
        const counted = await prisma.$queryRaw<{ g: string; t: number; i: number; n: number }[]>`
            SELECT ${group} AS g, ${slot} AS t, h.i::int AS i, sum(h.n)::float8 AS n
            FROM "TelemetryMetricSeries" s JOIN "TelemetryMetricPoint" p ON p."seriesId" = s."id",
                 unnest(p."hist") WITH ORDINALITY AS h(n, i)
            WHERE ${where} AND h.n > 0 AND ${group} IN (${Prisma.join(lines)})
            GROUP BY 1, 2, 3`;
        for (const one of counted) {
            const key = `${one.t} ${one.g}`;
            const hist = hists.get(key) ?? new Array<number>(metrics.BUCKETS.size).fill(0);
            hist[one.i - 1] = one.n;
            hists.set(key, hist);
        }
    }
    const read = (row: Row): number | null => {
        if (share !== undefined)
            return metrics.quantile(hists.get(`${row.t} ${row.g}`) ?? [], share, row.min, row.max);
        if (kind === "gauge") return row.value;
        const much = kind === "histogram" ? row.count : row.sum;
        if (measure === "avg") return row.count > 0 ? row.sum / row.count : null;
        return measure === "rate" ? much / (step / 1000) : much;
    };
    // Nothing counted is a zero; nothing measured is a gap.
    const empty = kind !== "gauge" && (measure === "rate" || measure === "total") ? 0 : null;
    const slots = whole ? 1 : Math.ceil((window.to - from) / step);
    const lines = new Map<string, (number | null)[]>();
    for (const row of rows) {
        const line = lines.get(row.g) ?? new Array<number | null>(slots).fill(empty);
        if (row.t >= 0 && row.t < slots) line[row.t] = read(row);
        lines.set(row.g, line);
    }
    if (lines.size === 0 && !query.by && empty === 0) lines.set("", new Array<number>(slots).fill(0));
    return {
        unit: measureUnit(kind, measure, metric.unit),
        from,
        to: window.to,
        of: rows[0]?.groups ?? lines.size,
        lines: [...lines].map(([label, values]) => ({
            label,
            points: bridged(values.map((v, at) => ({ t: from + at * step, v })))
        }))
    };
}

type Drawn = { readonly t: number; readonly v: number | null };

/** A report that came a little late is not a gap: up to two empty points between measured
 *  ones are left out, so the line goes on. */
function bridged(points: readonly Drawn[]): Drawn[] {
    const measured = (at: number, way: 1 | -1) =>
        [1, 2].some((far) => (points[at + far * way]?.v ?? null) !== null);
    return points.filter((point, at) => point.v !== null || !(measured(at, 1) && measured(at, -1)));
}

/** Minutes past two days, hours past a year, and what has reported nothing since. */
export async function pruneMetrics(now: Date = new Date()): Promise<void> {
    for (const [grain, kept] of [
        [1, MINUTES_KEPT_MS],
        [60, HOURS_KEPT_MS]
    ] as const) {
        // In batches: one statement over a busy day would hold its rows for minutes.
        for (let pass = 0; pass < 200; pass++) {
            const removed = await prisma.$executeRaw`
                DELETE FROM "TelemetryMetricPoint" WHERE ctid = ANY(ARRAY(
                    SELECT ctid FROM "TelemetryMetricPoint"
                    WHERE "grain" = ${grain} AND "at" < ${utc(now.getTime() - kept)} LIMIT ${PRUNE_BATCH}
                ))`;
            if (removed < PRUNE_BATCH) break;
        }
    }
    const quiet = { lastSeen: { lt: new Date(now.getTime() - HOURS_KEPT_MS) } };
    await prisma.telemetryMetricSeries.deleteMany({ where: quiet });
    await prisma.telemetryMetric.deleteMany({ where: { ...quiet, series: { none: {} } } });
}
