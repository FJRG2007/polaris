/**
 * A camera recording on movement writes thousands of short clips a day. The
 * timeline must still reach the last of them: spans for drawing, real clips
 * around an instant for playing.
 *
 * The database is a stand-in that answers each statement the way Postgres would.
 */

import { describe, expect, it, vi } from "vitest";
import * as model from "@polaris-app/places/src/lib/timeline-model";
import { clipsAround, readTimeline } from "@polaris-app/places/src/lib/timeline";

const day = Date.UTC(2026, 11, 27);
const DAY_MS = 86_400_000;
const COUNT = 1700;
const STEP = Math.floor(DAY_MS / COUNT);

const { clips, ids } = vi.hoisted(() => {
    const ids = ["front", "yard"];
    const start = Date.UTC(2026, 11, 27);
    const step = Math.floor(86_400_000 / 1700);
    const clips = ids.flatMap((cameraId) =>
        Array.from({ length: 1700 }, (_, index) => ({
            id: `${cameraId}-${index}`,
            cameraId,
            start: start + index * step,
            end: start + index * step + 30_000,
            reason: "motion",
            pinned: false
        }))
    );
    return { clips, ids };
});

vi.mock("@polaris-app/places/src/lib/events", () => ({ parseEventZones: () => [] }));
vi.mock("@polaris/db", () => {
    interface Query {
        strings: readonly string[];
        values: readonly unknown[];
    }
    /** The statement's text and its bound values, nested fragments put in. */
    const flat = (query: Query, params: unknown[]): string =>
        query.strings.reduce((text, piece, index) => {
            if (index >= query.values.length) return text + piece;
            const value = query.values[index] as Query | undefined;
            if (value && typeof value === "object" && "strings" in value)
                return text + piece + flat(value, params);
            params.push(value);
            return `${text}${piece}?`;
        }, "");
    const ms = (value: unknown) => Math.round((value as number) * 1000);
    /** Each camera's first `limit` of the clips that pass, as LATERAL does. */
    const perCamera = (
        cameras: string[],
        limit: number,
        passes: (clip: (typeof clips)[number]) => boolean
    ) =>
        cameras.flatMap((id) =>
            clips.filter((clip) => clip.cameraId === id && passes(clip)).slice(0, limit)
        );
    return {
        Prisma: { sql: (strings: string[], ...values: unknown[]) => ({ strings, values }) },
        prisma: {
            camera: {
                findMany: async () =>
                    ids.map((id) => ({ id, name: id, recording: "motion", detector: "x" }))
            },
            $queryRaw: async (query: Query) => {
                const params: unknown[] = [];
                const text = flat(query, params);
                if (text.includes("WITH clips AS")) {
                    const [cameras, , , to, from, gap] = params;
                    return (cameras as string[]).flatMap((cameraId) => {
                        const spans: Record<string, unknown>[] = [];
                        let last: Record<string, any> | undefined;
                        for (const clip of clips) {
                            if (clip.cameraId !== cameraId) continue;
                            if (clip.start >= ms(to) || clip.end <= ms(from)) continue;
                            if (last && clip.start <= last.end + ms(gap)) {
                                last.end = Math.max(last.end, clip.end);
                                last.lastStart = clip.start;
                                last.count += 1;
                                continue;
                            }
                            last = {
                                ...clip,
                                lastStart: clip.start,
                                count: 1,
                                kept: 0,
                                continuous: false
                            };
                            spans.push(last);
                        }
                        return spans;
                    });
                }
                if (text.includes('FROM "CameraClip"')) {
                    const cameras = params[0] as string[];
                    const limit = params[params.length - 1] as number;
                    // A window names its end; the read around an instant has none.
                    if (params.length === 5)
                        return perCamera(
                            cameras,
                            limit,
                            (clip) => clip.start < ms(params[2]) && clip.end > ms(params[3])
                        );
                    return perCamera(cameras, limit, (clip) => clip.end >= ms(params[2]));
                }
                return [];
            }
        }
    };
});

const read = (from: number, to: number) =>
    readTimeline("app", { from: new Date(from), to: new Date(to), width: 1000 });

describe("a day of thirty-second clips on two cameras", () => {
    it("reaches the last clip of each camera", async () => {
        const lanes = await read(day, day + DAY_MS);
        const last = day + (COUNT - 1) * STEP;
        expect(lanes).toHaveLength(2);
        for (const lane of lanes) {
            expect(lane.dense).toBe(true);
            expect(lane.clips.length).toBeLessThanOrEqual(1000);
            expect(model.recordingsIn(lane.clips)).toBe(COUNT);
            expect(model.clipAt(lane.clips, last + 1_000)).not.toBeNull();
        }
    });

    it("sends the real clips once the window is narrow enough", async () => {
        const [front] = await read(day + DAY_MS - 3_600_000, day + DAY_MS);
        expect(front!.dense).toBe(false);
        expect(front!.clips.at(-1)!.id).toBe(`front-${COUNT - 1}`);
        expect(front!.clips.every((clip) => clip.count === undefined)).toBe(true);
    });

    it("resolves the clip that plays at an instant", async () => {
        const at = day + 1500 * STEP + 5_000;
        const [front] = await clipsAround("app", { cameraIds: ["front"], at: new Date(at) });
        expect(model.clipAt(front!.clips, at)!.id).toBe("front-1500");
        expect(model.covering([front!], at)).toBe(front);
        expect(front!.partial).toBe(true);
        expect(front!.to).toBeLessThan(front!.clips.at(-1)!.start);
    });
});
