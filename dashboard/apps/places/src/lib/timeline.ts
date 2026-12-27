/**
 * What was recorded, and what happened while it was, for a window of time.
 *
 * The question behind the timeline is "what is there between these two instants
 * on these cameras", so every read here is bounded by a window and a count: a
 * camera recording all day has hundreds of segments a week, and the screen only
 * ever draws the part somebody is looking at.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { HomeError } from "./home-error";
import { parseEventZones } from "./events";
import type { ClipCause } from "./timeline-model";
import { footageFileName } from "./footage-name";

/** The widest window one read answers. A day, with room to spare for a track
 *  that has been zoomed out across midnight. */
export const MAX_WINDOW_MS = 48 * 60 * 60 * 1000;

/** The most clips and events one read returns per camera. Segments are five
 *  minutes, so a day of continuous recording is under three hundred. */
const CLIP_CEILING = 600;
const EVENT_CEILING = 500;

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
    readonly clips: readonly {
        readonly id: string;
        readonly start: number;
        readonly end: number;
        readonly reason: string;
        readonly cause: ClipCause | null;
        /** Kept, so a delete leaves it. */
        readonly pinned?: boolean;
    }[];
    readonly events: readonly TimelineEvent[];
}

export interface TimelineQuery {
    readonly placeId?: string | null;
    readonly cameraIds?: readonly string[] | null;
    readonly from: Date;
    readonly to: Date;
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

/**
 * One lane per camera for a window: the clips that overlap it and the events
 * inside it. Two queries for all cameras, whatever their number, each served by
 * an index on (camera, time).
 */
export async function readTimeline(
    installedAppId: string,
    query: TimelineQuery
): Promise<TimelineLane[]> {
    const { from, to } = checkedWindow(query.from, query.to);
    const cameras = await camerasOf(installedAppId, query);
    if (cameras.length === 0) return [];
    const ids = cameras.map((camera) => camera.id);

    const [clips, events] = await Promise.all([
        prisma.cameraClip.findMany({
            where: {
                cameraId: { in: ids },
                startedAt: { lt: to },
                // A segment still being written has no end and is still going.
                OR: [{ endedAt: null }, { endedAt: { gt: from } }]
            },
            orderBy: { startedAt: "asc" },
            take: CLIP_CEILING * cameras.length,
            select: { id: true, cameraId: true, startedAt: true, endedAt: true, reason: true, pinned: true }
        }),
        prisma.cameraEvent.findMany({
            where: { cameraId: { in: ids }, at: { gte: from, lte: to } },
            orderBy: { at: "asc" },
            take: EVENT_CEILING * cameras.length,
            select: {
                id: true,
                cameraId: true,
                at: true,
                endedAt: true,
                kind: true,
                label: true,
                zones: true,
                stillKey: true
            }
        })
    ]);

    // What started the recordings kept on movement, asked for by the recordings
    // being returned so nothing else takes their room - and by camera and time,
    // which is the index there is.
    const triggers = await prisma.cameraEvent.findMany({
        where: {
            cameraId: { in: ids },
            at: { gte: new Date(from.getTime() - TRIGGER_REACH_MS), lte: to },
            clipId: { in: clips.map((clip) => clip.id) }
        },
        orderBy: { at: "asc" },
        take: CLIP_CEILING * cameras.length,
        select: { clipId: true, at: true, kind: true, label: true, zones: true }
    });

    const causes = new Map<string, ClipCause>();
    for (const event of triggers) {
        if (!event.clipId || causes.has(event.clipId)) continue;
        causes.set(event.clipId, {
            at: event.at.getTime(),
            kind: event.kind,
            label: event.label,
            zones: parseEventZones(event.zones)
        });
    }

    const now = Date.now();
    return cameras.map((camera) => ({
        cameraId: camera.id,
        name: camera.name,
        recording: camera.recording,
        detects: camera.detector !== "none",
        clips: clips
            .filter((clip) => clip.cameraId === camera.id)
            .slice(0, CLIP_CEILING)
            .map((clip) => ({
                id: clip.id,
                start: clip.startedAt.getTime(),
                end: (clip.endedAt ?? new Date(now)).getTime(),
                reason: clip.reason,
                cause: causes.get(clip.id) ?? null,
                pinned: clip.pinned
            })),
        events: events
            .filter((event) => event.cameraId === camera.id)
            .slice(0, EVENT_CEILING)
            .map((event) => ({
                id: event.id,
                at: event.at.getTime(),
                endedAt: event.endedAt?.getTime() ?? null,
                kind: event.kind,
                label: event.label,
                zones: parseEventZones(event.zones),
                still: Boolean(event.stillKey)
            }))
    }));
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

/** The most clips one export names: an hour of five-minute segments. */
const EXPORT_CEILING = 12;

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
            startedAt: { lt: to },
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
