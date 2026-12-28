/**
 * What was recorded, and what happened while it was, for a window of time.
 *
 * The question behind the timeline is "what is there between these two instants
 * on these cameras", so every read here is bounded by a window and a count: a
 * camera recording all day has hundreds of segments a week, and the screen only
 * ever draws the part somebody is looking at.
 *
 * A camera recording on movement writes thousands of short clips a day, so a
 * window is never cut off at a row count. Each camera is bounded on its own: up
 * to CLIP_CEILING recordings it gets them all; past that it is `dense`, and the
 * database folds neighbors closer than a few pixels into spans (gaps and
 * islands), so what comes back is bounded by the width of the track and still
 * reaches the end of the window. A span names its clips by their start range,
 * which is what delete and download act on. Playing inside a dense lane asks
 * `clipsAround` for the real clips at that instant. Events too dense to draw are
 * one marker per few pixels, counted.
 *
 * Server-only.
 */

import { Prisma, prisma } from "@polaris/db";
import { HomeError } from "./home-error";
import { parseEventZones } from "./events";
import * as model from "./timeline-model";
import { footageFileName } from "./footage-name";

/** The widest window one read answers. A day, with room to spare for a track
 *  that has been zoomed out across midnight. */
export const MAX_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The most recordings and events one camera returns one by one. Past it they
 *  are folded: see the module comment. */
export const CLIP_CEILING = 600;
export const EVENT_CEILING = 500;

/** The most real clips one camera answers around an instant. */
export const DETAIL_CEILING = 200;
/** How far before the asked instant that answer starts, for a step back. */
const DETAIL_LEAD_MS = 2 * 60 * 1000;

/** Longer than any clip the recorder writes (15 minutes at most), so a read of a
 *  window starts in the index near it rather than at the camera's first clip. */
const CLIP_REACH_MS = 60 * 60 * 1000;

/** Track pixels closer than which two recordings draw as one, and the width of
 *  an event marker. */
const SPAN_GAP_PX = 3;
const MARKER_PX = 4;
const DEFAULT_WIDTH = 1000;
const MIN_WIDTH = 200;
const MAX_WIDTH = 4000;

/** How far before the window an event may be and still have started a recording
 *  that is in it. */
const TRIGGER_REACH_MS = 2 * 60 * 1000;

/** How many cameras one read covers: the cameras of a place, bounded. */
const CAMERA_CEILING = 64;

export interface TimelineEvent {
    readonly id: string;
    readonly at: number;
    readonly endedAt: number | null;
    readonly kind: string;
    readonly label: string | null;
    readonly zones: readonly string[];
    /** Whether a still was kept with it. */
    readonly still?: boolean;
    /** How many more events this marker stands for, in a dense lane. */
    readonly more?: number;
}

export interface TimelineClip {
    /** The clip's id; for a span, its first clip's. */
    readonly id: string;
    readonly start: number;
    readonly end: number;
    readonly reason: string;
    readonly cause: model.ClipCause | null;
    /** Kept, so a delete leaves it. A span: every clip in it is. */
    readonly pinned?: boolean;
    /** Set on a span: how many clips it stands for, how many of them are kept,
     *  and when the last one started. */
    readonly count?: number;
    readonly kept?: number;
    readonly lastStart?: number;
}

export interface TimelineLane {
    readonly cameraId: string;
    readonly name: string;
    /** off | motion | continuous - so an empty lane can say whether that is
     *  because nothing is being kept. */
    readonly recording: string;
    /** Whether anything looks for movement on it, which recording on movement
     *  cannot happen without. */
    readonly detects: boolean;
    /** Too many recordings to send one by one: `clips` are spans. */
    readonly dense?: boolean;
    readonly clips: readonly TimelineClip[];
    readonly events: readonly TimelineEvent[];
}

export interface TimelineQuery {
    readonly placeId?: string | null;
    readonly cameraIds?: readonly string[] | null;
    readonly from: Date;
    readonly to: Date;
    /** The track's width in pixels, which decides how close is too close to draw. */
    readonly width?: number;
}

/** The real recordings of one camera around an instant, and the stretch of time
 *  they are complete for. */
export interface CameraStretch extends model.Stretch {
    readonly cameraId: string;
    readonly clips: readonly TimelineClip[];
}

/** A window that is a real, forward, bounded stretch of time. */
export function checkedWindow(from: Date, to: Date): { from: Date; to: Date } {
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from)
        throw new HomeError("That is not a stretch of time");
    if (to.getTime() - from.getTime() > MAX_WINDOW_MS)
        throw new HomeError("That is too long a stretch");
    return { from, to };
}

async function camerasOf(
    installedAppId: string,
    query: Pick<TimelineQuery, "placeId" | "cameraIds">
) {
    return prisma.camera.findMany({
        where: {
            installedAppId,
            ...(query.placeId ? { placeId: query.placeId } : {}),
            ...(query.cameraIds?.length ? { id: { in: [...query.cameraIds] } } : {})
        },
        orderBy: { name: "asc" },
        take: CAMERA_CEILING,
        select: { id: true, name: true, recording: true, detector: true }
    });
}

/** An instant as the database keeps it: UTC without a zone. */
function stamp(ms: number) {
    return Prisma.sql`(to_timestamp(${ms / 1000}::double precision) AT TIME ZONE 'UTC')`;
}

/** A column of instants back as epoch milliseconds. */
function epoch(column: Prisma.Sql) {
    return Prisma.sql`(EXTRACT(EPOCH FROM ${column}) * 1000)::double precision`;
}

/** The recordings of one camera that overlap a stretch. */
function overlapping(cameraId: Prisma.Sql, from: number, to: number) {
    return Prisma.sql`"cameraId" = ${cameraId}
        AND "startedAt" >= ${stamp(from - CLIP_REACH_MS)} AND "startedAt" < ${stamp(to)}
        AND ("endedAt" IS NULL OR "endedAt" > ${stamp(from)})`;
}

interface ClipRow {
    id: string;
    cameraId: string;
    start: number;
    end: number | null;
    reason: string;
    pinned: boolean;
}

/** Up to `limit` clips of each camera, earliest first: one statement, one index
 *  walk per camera, so a busy camera takes no room from a quiet one. */
function clipRows(
    ids: readonly string[],
    where: (cameraId: Prisma.Sql) => Prisma.Sql,
    limit: number
) {
    return prisma.$queryRaw<ClipRow[]>(Prisma.sql`
        SELECT k."id"::text AS "id", k."cameraId"::text AS "cameraId",
            ${epoch(Prisma.sql`k."startedAt"`)} AS "start",
            ${epoch(Prisma.sql`k."endedAt"`)} AS "end",
            k."reason" AS "reason", k."pinned" AS "pinned"
        FROM unnest(${[...ids]}::uuid[]) AS cam("camera")
        CROSS JOIN LATERAL (
            SELECT "id", "cameraId", "startedAt", "endedAt", "reason", "pinned" FROM "CameraClip"
            WHERE ${where(Prisma.sql`cam."camera"`)}
            ORDER BY "startedAt" LIMIT ${limit}
        ) k
        ORDER BY k."startedAt"`);
}

interface SpanRow {
    id: string;
    cameraId: string;
    start: number;
    lastStart: number;
    end: number;
    count: number;
    kept: number;
    continuous: boolean;
}

/** Every recording of these cameras in the window, neighbors closer than `gap`
 *  folded into one. */
function spanRows(ids: readonly string[], from: number, to: number, gap: number, now: number) {
    return prisma.$queryRaw<SpanRow[]>(Prisma.sql`
        WITH clips AS (
            SELECT k.* FROM unnest(${[...ids]}::uuid[]) AS cam("camera")
            CROSS JOIN LATERAL (
                SELECT "id", "cameraId", "startedAt",
                    COALESCE("endedAt", ${stamp(now)}) AS "until", "reason", "pinned"
                FROM "CameraClip"
                WHERE ${overlapping(Prisma.sql`cam."camera"`, from, to)}
            ) k
        ), reached AS (
            SELECT *, MAX("until") OVER (
                PARTITION BY "cameraId" ORDER BY "startedAt", "id"
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ) AS "before" FROM clips
        ), numbered AS (
            SELECT *, SUM(CASE
                    WHEN "startedAt" <= "before" + make_interval(secs => ${gap / 1000}::double precision)
                    THEN 0 ELSE 1 END)
                OVER (PARTITION BY "cameraId" ORDER BY "startedAt", "id") AS "island"
            FROM reached
        )
        SELECT (array_agg("id"::text ORDER BY "startedAt", "id"))[1] AS "id",
            "cameraId"::text AS "cameraId",
            ${epoch(Prisma.sql`MIN("startedAt")`)} AS "start",
            ${epoch(Prisma.sql`MAX("startedAt")`)} AS "lastStart",
            ${epoch(Prisma.sql`MAX("until")`)} AS "end",
            COUNT(*)::int AS "count",
            (COUNT(*) FILTER (WHERE "pinned"))::int AS "kept",
            bool_and("reason" = 'continuous') AS "continuous"
        FROM numbered
        GROUP BY "cameraId", "island"
        ORDER BY "start"`);
}

interface EventRow {
    id: string;
    cameraId: string;
    at: number;
    endedAt: number | null;
    kind: string;
    label: string | null;
    zones: string;
    still: boolean;
    more?: number;
}

function eventColumns() {
    return Prisma.sql`"id"::text AS "id", "cameraId"::text AS "cameraId",
        ${epoch(Prisma.sql`"at"`)} AS "at", ${epoch(Prisma.sql`"endedAt"`)} AS "endedAt",
        "kind", "label", "zones", ("stillKey" IS NOT NULL) AS "still"`;
}

function eventRows(ids: readonly string[], from: number, to: number) {
    return prisma.$queryRaw<EventRow[]>(Prisma.sql`
        SELECT ${eventColumns()}
        FROM unnest(${[...ids]}::uuid[]) AS cam("camera")
        CROSS JOIN LATERAL (
            SELECT * FROM "CameraEvent"
            WHERE "cameraId" = cam."camera" AND "at" >= ${stamp(from)} AND "at" <= ${stamp(to)}
            ORDER BY "at" LIMIT ${EVENT_CEILING + 1}
        ) k
        ORDER BY k."at"`);
}

/** One event for each marker's width of time: the one that matters most, and how
 *  many others are under it. */
function markerRows(ids: readonly string[], from: number, to: number, bucket: number) {
    return prisma.$queryRaw<EventRow[]>(Prisma.sql`
        SELECT DISTINCT ON ("cameraId", "slot") ${eventColumns()},
            (COUNT(*) OVER (PARTITION BY "cameraId", "slot"))::int - 1 AS "more"
        FROM (
            SELECT *, floor(EXTRACT(EPOCH FROM ("at" - ${stamp(from)}))
                / ${bucket / 1000}::double precision) AS "slot"
            FROM "CameraEvent"
            WHERE "cameraId" = ANY(${[...ids]}::uuid[])
                AND "at" >= ${stamp(from)} AND "at" <= ${stamp(to)}
        ) e
        ORDER BY "cameraId", "slot",
            CASE "kind" WHEN 'tamper' THEN 0 WHEN 'offline' THEN 0 WHEN 'person' THEN 1
                WHEN 'face' THEN 1 WHEN 'motion' THEN 3 ELSE 2 END,
            "at"`);
}

/** What started each of these recordings, one event apiece, asked for by the
 *  recordings being returned - and by camera and time, which is the index. */
async function causesOf(
    ids: readonly string[],
    clips: readonly ClipRow[]
): Promise<Map<string, model.ClipCause>> {
    if (clips.length === 0) return new Map();
    const first = clips.reduce((least, clip) => Math.min(least, clip.start), Infinity);
    const last = clips.reduce((most, clip) => Math.max(most, clip.end ?? Date.now()), 0);
    const rows = await prisma.$queryRaw<
        { clipId: string; at: number; kind: string; label: string | null; zones: string }[]
    >(Prisma.sql`
        SELECT DISTINCT ON ("clipId") "clipId"::text AS "clipId",
            ${epoch(Prisma.sql`"at"`)} AS "at", "kind", "label", "zones"
        FROM "CameraEvent"
        WHERE "cameraId" = ANY(${[...ids]}::uuid[])
            AND "at" >= ${stamp(first - TRIGGER_REACH_MS)} AND "at" <= ${stamp(last)}
            AND "clipId" = ANY(${clips.map((clip) => clip.id)}::uuid[])
        ORDER BY "clipId", "CameraEvent"."at"`);
    return new Map(
        rows.map((row) => [
            row.clipId,
            {
                at: Math.round(row.at),
                kind: row.kind,
                label: row.label,
                zones: parseEventZones(row.zones)
            }
        ])
    );
}

function toClip(row: ClipRow, causes: Map<string, model.ClipCause>, now: number): TimelineClip {
    return {
        id: row.id,
        start: Math.round(row.start),
        end: row.end === null ? now : Math.round(row.end),
        reason: row.reason,
        cause: causes.get(row.id) ?? null,
        pinned: row.pinned
    };
}

function toSpan(row: SpanRow): TimelineClip {
    return {
        id: row.id,
        start: Math.round(row.start),
        end: Math.round(row.end),
        reason: row.continuous ? "continuous" : "motion",
        cause: null,
        pinned: row.kept === row.count,
        count: row.count,
        kept: row.kept,
        lastStart: Math.round(row.lastStart)
    };
}

/** The cameras holding more rows than one camera returns one by one. */
function overflowing(rows: readonly { cameraId: string }[], ceiling: number): Set<string> {
    const held = new Map<string, number>();
    for (const row of rows) held.set(row.cameraId, (held.get(row.cameraId) ?? 0) + 1);
    return new Set([...held].filter(([, count]) => count > ceiling).map(([id]) => id));
}

/**
 * One lane per camera for a window: the recordings that overlap it and the
 * events inside it, all of them, folded where there are too many to send.
 */
export async function readTimeline(
    installedAppId: string,
    query: TimelineQuery
): Promise<TimelineLane[]> {
    const { from, to } = checkedWindow(query.from, query.to);
    const cameras = await camerasOf(installedAppId, query);
    if (cameras.length === 0) return [];
    const ids = cameras.map((camera) => camera.id);
    const start = from.getTime();
    const end = to.getTime();
    const asked = Number.isFinite(query.width) ? query.width! : DEFAULT_WIDTH;
    const pixel = (end - start) / Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, asked));
    const now = Date.now();

    const [clips, events] = await Promise.all([
        clipRows(ids, (id) => overlapping(id, start, end), CLIP_CEILING + 1),
        eventRows(ids, start, end)
    ]);
    const dense = overflowing(clips, CLIP_CEILING);
    const crowded = overflowing(events, EVENT_CEILING);
    const single = clips.filter((clip) => !dense.has(clip.cameraId));
    const gap = Math.max(model.JOIN_GAP_MS, pixel * SPAN_GAP_PX);

    const [spans, markers, causes] = await Promise.all([
        dense.size ? spanRows([...dense], start, end, gap, now) : [],
        crowded.size ? markerRows([...crowded], start, end, pixel * MARKER_PX) : [],
        causesOf(ids, single)
    ]);
    const marks = [...events.filter((event) => !crowded.has(event.cameraId)), ...markers];

    return cameras.map((camera) => ({
        cameraId: camera.id,
        name: camera.name,
        recording: camera.recording,
        detects: camera.detector !== "none",
        dense: dense.has(camera.id),
        clips: dense.has(camera.id)
            ? spans.filter((span) => span.cameraId === camera.id).map(toSpan)
            : single
                  .filter((clip) => clip.cameraId === camera.id)
                  .map((clip) => toClip(clip, causes, now)),
        events: marks
            .filter((event) => event.cameraId === camera.id)
            .map((event) => ({
                id: event.id,
                at: Math.round(event.at),
                endedAt: event.endedAt === null ? null : Math.round(event.endedAt),
                kind: event.kind,
                label: event.label,
                zones: parseEventZones(event.zones),
                still: event.still,
                ...(event.more ? { more: event.more } : {})
            }))
    }));
}

/**
 * The real recordings of each camera from just before an instant onwards: what
 * playing inside a dense lane needs.
 */
export async function clipsAround(
    installedAppId: string,
    query: { placeId?: string | null; cameraIds: readonly string[]; at: Date }
): Promise<CameraStretch[]> {
    if (Number.isNaN(query.at.getTime())) throw new HomeError("That is not a stretch of time");
    if (query.cameraIds.length === 0) return [];
    const cameras = await camerasOf(installedAppId, query);
    if (cameras.length === 0) return [];
    const ids = cameras.map((camera) => camera.id);
    const from = query.at.getTime() - DETAIL_LEAD_MS;
    const now = Date.now();
    const rows = await clipRows(
        ids,
        (id) => Prisma.sql`"cameraId" = ${id}
            AND "startedAt" >= ${stamp(from - CLIP_REACH_MS)}
            AND ("endedAt" IS NULL OR "endedAt" >= ${stamp(from)})`,
        DETAIL_CEILING
    );
    const causes = await causesOf(ids, rows);
    return ids.map((cameraId) => {
        const clips = rows
            .filter((row) => row.cameraId === cameraId)
            .map((row) => toClip(row, causes, now));
        const partial = clips.length === DETAIL_CEILING;
        const last = clips[clips.length - 1];
        return { cameraId, from, to: partial ? last!.start - 1 : now, partial, clips };
    });
}

/** The clips of some spans, for saving: at most one more than asked, so the
 *  caller can tell there were more. */
export async function clipIdsIn(
    installedAppId: string,
    ranges: readonly model.ClipRange[],
    limit: number
): Promise<string[]> {
    if (ranges.length === 0) return [];
    const rows = await prisma.cameraClip.findMany({
        where: { camera: { installedAppId }, OR: ranges.map(model.rangeFilter) },
        orderBy: { startedAt: "asc" },
        take: limit + 1,
        select: { id: true }
    });
    return rows.map((row) => row.id);
}

/**
 * The event before or after an instant: what "jump to the next event" asks.
 * Beyond the window on screen, which is why it is its own question.
 */
export async function neighborEvent(
    installedAppId: string,
    query: {
        placeId?: string | null;
        cameraIds?: readonly string[] | null;
        at: Date;
        direction: "previous" | "next";
    }
): Promise<{ id: string; cameraId: string; at: number } | null> {
    const cameras = await camerasOf(installedAppId, query);
    if (cameras.length === 0) return null;
    const next = query.direction === "next";
    const row = await prisma.cameraEvent.findFirst({
        where: {
            cameraId: { in: cameras.map((camera) => camera.id) },
            at: next ? { gt: query.at } : { lt: query.at }
        },
        orderBy: { at: next ? "asc" : "desc" },
        select: { id: true, cameraId: true, at: true }
    });
    return row ? { id: row.id, cameraId: row.cameraId, at: row.at.getTime() } : null;
}

/** The most clips one export names, and one more so the screen can say the range
 *  held others. */
const EXPORT_CEILING = model.SAVE_CEILING + 1;

/**
 * The recordings that cover a range of one camera, each with the name it should
 * be saved under. Whole clips: they are written by copying the camera's stream,
 * and cutting one needs a transcoder the dashboard does not carry.
 */
export async function exportRange(
    installedAppId: string,
    cameraId: string,
    from: Date,
    to: Date
): Promise<{ id: string; startedAt: number; fileName: string }[]> {
    checkedWindow(from, to);
    const camera = await prisma.camera.findFirst({
        where: { id: cameraId, installedAppId },
        select: { name: true }
    });
    if (!camera) throw new HomeError("Camera not found");
    const clips = await prisma.cameraClip.findMany({
        where: {
            cameraId,
            startedAt: { gte: new Date(from.getTime() - CLIP_REACH_MS), lt: to },
            OR: [{ endedAt: null }, { endedAt: { gt: from } }]
        },
        orderBy: { startedAt: "asc" },
        take: EXPORT_CEILING,
        select: { id: true, startedAt: true }
    });
    return clips.map((clip) => ({
        id: clip.id,
        startedAt: clip.startedAt.getTime(),
        fileName: footageFileName(camera.name, clip.startedAt, "mp4")
    }));
}
