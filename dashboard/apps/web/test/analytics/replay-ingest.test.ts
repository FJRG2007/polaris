/**
 * A chunk coming in and a recording being let go: what is stored, what is turned
 * away, and which recordings the cleanup removes. The database and the storage are
 * stand-ins; the rules under test are the service's own.
 */

import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    replay: { findUnique: vi.fn(), upsert: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(), aggregate: vi.fn(), deleteMany: vi.fn() },
    chunk: { findUnique: vi.fn(), create: vi.fn(), findMany: vi.fn() },
    session: { findUnique: vi.fn() },
    event: { count: vi.fn() },
    site: { findUnique: vi.fn() },
    raw: vi.fn()
}));
const storage = vi.hoisted(() => ({ streamFile: vi.fn(), removeStoredFiles: vi.fn() }));

vi.mock("@polaris/db", () => ({
    prisma: {
        analyticsReplay: db.replay,
        analyticsReplayChunk: db.chunk,
        analyticsSession: db.session,
        analyticsEvent: db.event,
        analyticsSite: db.site,
        $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
        $executeRaw: db.raw
    }
}));
vi.mock("@/lib/storage-target", () => ({
    LOCAL_TARGET: "local",
    resolveStorageTarget: async () => ({ id: "local", name: "this server", automatic: true }),
    driverForTarget: vi.fn(),
    streamFile: storage.streamFile
}));
vi.mock("@/lib/chat/attachments", () => ({ removeStoredFiles: storage.removeStoredFiles }));
vi.mock("@/lib/analytics-service", () => ({ dailySalt: async () => "salt" }));
vi.mock("@/lib/analytics-geoip", () => ({ countryForIp: () => null }));

import * as replays from "@/lib/analytics-replay";
import * as model from "@/lib/analytics-replay-model";
import * as options from "@/lib/analytics-tracker-options";

const SITE = "0190f2c2-0000-7000-8000-000000000001";
const OTHER = "0190f2c2-0000-7000-8000-000000000002";
const ID = "0190f2c2-7a3e-7c1b-8a52-3f6e1d2b4c5d";
const events = [
    { type: 4, timestamp: 1000, data: { href: "/", width: 1000, height: 800 } },
    { type: 3, timestamp: 1500, data: { source: 2, type: 2, id: 5, x: 10, y: 10 } },
    { type: 3, timestamp: 6000, data: { source: 1, positions: [] } }
];
const on = options.parseTrackerOptions(JSON.stringify({ replay: true }));
const NOW = Date.UTC(2026, 11, 16, 12);

function request(overrides: Partial<Parameters<typeof replays.ingestReplayChunk>[0]> = {}, seq = 0, body = gzipSync(JSON.stringify(events))) {
    return {
        site: { id: SITE },
        options: on,
        query: model.replayQuerySchema.parse({ key: "k", id: ID, seq: String(seq), enc: "gzip", u: "/pricing?utm_source=news", r: "https://news.example.com/post" }),
        body,
        ip: "203.0.113.9",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
        countryHeader: "ES",
        now: NOW,
        ...overrides
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    db.replay.findUnique.mockResolvedValue(null);
    db.replay.aggregate.mockResolvedValue({ _sum: { bytes: 0 } });
    db.replay.upsert.mockResolvedValue({});
    db.chunk.findUnique.mockResolvedValue(null);
    db.chunk.create.mockResolvedValue({});
    db.session.findUnique.mockResolvedValue(null);
    db.raw.mockResolvedValue(1);
    storage.streamFile.mockResolvedValue({ targetId: "local", size: 1, fellBackFrom: null });
    storage.removeStoredFiles.mockResolvedValue(undefined);
});

describe("taking a chunk in", () => {
    it("stores a valid chunk, with the visit described from the request that carried it", async () => {
        expect(await replays.ingestReplayChunk(request())).toBe("stored");
        const written = storage.streamFile.mock.calls[0]![0];
        expect(written.path).toBe(`polaris/analytics/replays/${SITE}/${ID}/0.gz`);
        expect(written.localFolder).toBe("analytics");
        const created = db.replay.upsert.mock.calls[0]![0].create;
        expect(created).toMatchObject({ id: ID, siteId: SITE, country: "ES", device: "desktop", clicks: 1, chunks: 1, events: 3 });
        expect(created.referrerSource).toBeTruthy();
        expect(db.chunk.create.mock.calls[0]![0].data).toMatchObject({ replayId: ID, seq: 0, connectionId: null });
    });

    it("does nothing for a site that has not switched replay on", async () => {
        expect(await replays.ingestReplayChunk(request({ options: options.parseTrackerOptions("{}") }))).toBe("ignored");
        expect(storage.streamFile).not.toHaveBeenCalled();
        expect(db.replay.upsert).not.toHaveBeenCalled();
    });

    it("never records a bot", async () => {
        expect(await replays.ingestReplayChunk(request({ userAgent: "Googlebot/2.1 (+http://www.google.com/bot.html)" }))).toBe("ignored");
        expect(storage.streamFile).not.toHaveBeenCalled();
    });

    it("turns away a chunk that is not events, before touching storage", async () => {
        expect(await replays.ingestReplayChunk(request({ body: gzipSync("{}") }))).toBe("refused");
        expect(await replays.ingestReplayChunk(request({ body: new Uint8Array([1, 2, 3]) }))).toBe("refused");
        expect(storage.streamFile).not.toHaveBeenCalled();
    });

    it("will not add to another site's recording", async () => {
        db.replay.findUnique.mockResolvedValue({ siteId: OTHER, startedAt: new Date(NOW), chunks: 1, events: 3, bytes: 100 });
        expect(await replays.ingestReplayChunk(request({}, 1))).toBe("refused");
        expect(storage.streamFile).not.toHaveBeenCalled();
    });

    it("keeps a retried chunk from being counted twice", async () => {
        db.replay.findUnique.mockResolvedValue({ siteId: SITE, startedAt: new Date(NOW - 5000), chunks: 1, events: 3, bytes: 100 });
        db.chunk.findUnique.mockResolvedValue({ seq: 1 });
        expect(await replays.ingestReplayChunk(request({}, 1))).toBe("ignored");
        expect(storage.streamFile).not.toHaveBeenCalled();
        expect(db.replay.upsert).not.toHaveBeenCalled();
    });

    it("refuses a new recording once the site holds as much as its limit", async () => {
        db.replay.aggregate.mockResolvedValue({ _sum: { bytes: on.replayCapMb * 1024 * 1024 } });
        expect(await replays.ingestReplayChunk(request())).toBe("refused");
        expect(storage.streamFile).not.toHaveBeenCalled();
    });

    it("keeps taking chunks of a recording already under way when the site is at its limit", async () => {
        db.replay.aggregate.mockResolvedValue({ _sum: { bytes: on.replayCapMb * 1024 * 1024 } });
        db.replay.findUnique.mockResolvedValue({ siteId: SITE, startedAt: new Date(NOW - 5000), chunks: 1, events: 3, bytes: 100 });
        expect(await replays.ingestReplayChunk(request({}, 1))).toBe("stored");
    });

    it("stops a recording at its caps", async () => {
        db.replay.findUnique.mockResolvedValue({ siteId: SITE, startedAt: new Date(NOW - model.REPLAY_CAPS.durationMs - model.REPLAY_CAPS.graceMs - 1), chunks: 1, events: 3, bytes: 100 });
        expect(await replays.ingestReplayChunk(request({}, 1))).toBe("refused");
        db.replay.findUnique.mockResolvedValue({ siteId: SITE, startedAt: new Date(NOW - 5000), chunks: 1, events: model.REPLAY_CAPS.events - 1, bytes: 100 });
        expect(await replays.ingestReplayChunk(request({}, 1))).toBe("refused");
        expect(storage.streamFile).not.toHaveBeenCalled();
    });

    it("takes the file away again when the row cannot be written", async () => {
        db.chunk.create.mockRejectedValue(new Error("database"));
        await expect(replays.ingestReplayChunk(request())).rejects.toThrow("database");
        expect(storage.removeStoredFiles).toHaveBeenCalledWith([{ connectionId: null, path: `polaris/analytics/replays/${SITE}/${ID}/0.gz` }], "analytics");
    });

    it("counts the session's custom events once it can find the session", async () => {
        db.session.findUnique.mockResolvedValue({ id: "s" });
        db.event.count.mockResolvedValue(3);
        await replays.ingestReplayChunk(request());
        expect(db.replay.upsert.mock.calls[0]![0].create).toMatchObject({ linked: true, customEvents: 3 });
    });
});

describe("the retention pass", () => {
    const old = new Date(NOW - 40 * 86_400_000);

    function site(json: Record<string, unknown>) {
        db.site.findUnique.mockResolvedValue({ trackerOptions: JSON.stringify(json) });
    }

    it("removes recordings older than the site's retention, files first", async () => {
        site({ replay: true, replayRetentionDays: 30 });
        db.replay.groupBy.mockResolvedValue([{ siteId: SITE, _sum: { bytes: 1000 } }]);
        db.replay.findMany.mockResolvedValueOnce([{ id: "old-1", startedAt: old }, { id: "old-2", startedAt: old }]);
        db.chunk.findMany.mockResolvedValue([{ connectionId: null, path: "a/0.gz" }]);
        db.replay.deleteMany.mockResolvedValue({ count: 2 });
        expect(await replays.pruneReplays(NOW)).toBe(2);
        expect(db.replay.findMany.mock.calls[0]![0].where.startedAt.lt.getTime()).toBe(NOW - 30 * 86_400_000);
        expect(storage.removeStoredFiles).toHaveBeenCalledWith([{ connectionId: null, path: "a/0.gz" }], "analytics");
        expect(db.replay.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["old-1", "old-2"] } } });
    });

    it("uses the site's own retention, not a fixed one", async () => {
        site({ replay: true, replayRetentionDays: 7 });
        db.replay.groupBy.mockResolvedValue([{ siteId: SITE, _sum: { bytes: 1000 } }]);
        db.replay.findMany.mockResolvedValueOnce([]);
        await replays.pruneReplays(NOW);
        expect(db.replay.findMany.mock.calls[0]![0].where.startedAt.lt.getTime()).toBe(NOW - 7 * 86_400_000);
    });

    it("removes the oldest of a site over its cap and nothing of one under it", async () => {
        const mb = 1024 * 1024;
        site({ replay: true, replayCapMb: 50 });
        db.replay.groupBy.mockResolvedValue([{ siteId: SITE, _sum: { bytes: 80 * mb } }]);
        db.replay.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
            { id: "a", bytes: 30 * mb },
            { id: "b", bytes: 30 * mb },
            { id: "c", bytes: 20 * mb }
        ]);
        db.replay.aggregate.mockResolvedValue({ _sum: { bytes: 80 * mb } });
        db.chunk.findMany.mockResolvedValue([]);
        db.replay.deleteMany.mockResolvedValue({ count: 1 });
        await replays.pruneReplays(NOW);
        expect(db.replay.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["a"] } } });

        vi.clearAllMocks();
        site({ replay: true, replayCapMb: 50 });
        db.replay.groupBy.mockResolvedValue([{ siteId: SITE, _sum: { bytes: 10 * mb } }]);
        db.replay.findMany.mockResolvedValue([]);
        expect(await replays.pruneReplays(NOW)).toBe(0);
        expect(db.replay.deleteMany).not.toHaveBeenCalled();
    });

    it("does nothing when nothing is recorded", async () => {
        db.replay.groupBy.mockResolvedValue([]);
        expect(await replays.pruneReplays(NOW)).toBe(0);
    });
});

describe("the site's switches", () => {
    it("start off, and are served to the script only when on", () => {
        const none = options.parseTrackerOptions("{}");
        expect(none).toMatchObject({ heatmaps: false, replay: false, replayMaskText: false, replaySample: 100, replayRetentionDays: 30 });
        // The visitor id is on for every site; heatmaps and replay add nothing until switched on.
        expect(options.scriptOptions(none)).toEqual({ "data-visitor-id": true });
        const set = options.parseTrackerOptions(JSON.stringify({ heatmaps: true, heatmapPaths: ["/a"], replay: true, replaySample: 25, replayMaskText: true }));
        expect(options.scriptOptions(set)).toEqual({
            "data-visitor-id": true,
            "data-heatmaps": true,
            "data-heatmap-paths": ["/a"],
            "data-replay": true,
            "data-replay-sample": 25,
            "data-replay-mask-text": true
        });
    });

    it("refuse a sample outside 1 to 100 and a cap that would hold nothing", () => {
        expect(options.parseTrackerOptions('{"replaySample":0}').replaySample).toBe(100);
        expect(options.parseTrackerOptions('{"replaySample":101}').replay).toBe(false);
        expect(options.parseTrackerOptions('{"replayCapMb":1}').replayCapMb).toBe(2048);
    });
});
