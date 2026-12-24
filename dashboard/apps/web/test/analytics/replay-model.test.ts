/**
 * The bounds a recording is held to, what is worked out of its events, and which
 * recordings a cleanup chooses. No database or storage: these are the pure rules.
 */

import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import * as model from "@/lib/analytics-replay-model";
import { unpackChunk } from "@/lib/analytics-replay-unpack";

const ID = "0190f2c2-7a3e-7c1b-8a52-3f6e1d2b4c5d";
const click = (at: number, x = 100, y = 100) => ({ type: 3, timestamp: at, data: { source: 2, type: 2, id: 5, x, y } });
const mutation = (at: number) => ({ type: 3, timestamp: at, data: { source: 0, adds: [{}], removes: [], texts: [], attributes: [] } });
const meta = (at: number) => ({ type: 4, timestamp: at, data: { href: "/", width: 1000, height: 800 } });
const idle = (at: number) => ({ type: 3, timestamp: at, data: { source: 1, positions: [] } });

describe("the chunk's query", () => {
    const base = { key: "k", id: ID, seq: "0", enc: "gzip" };

    it("takes a well-formed one and fills the rest", () => {
        const parsed = model.replayQuerySchema.parse(base);
        expect(parsed).toMatchObject({ seq: 0, w: 0, mt: "0", p: "0", u: "/" });
    });

    it("refuses an id that is not a uuid, a sequence past the cap, an unknown encoding and long addresses", () => {
        expect(model.replayQuerySchema.safeParse({ ...base, id: "../../etc" }).success).toBe(false);
        expect(model.replayQuerySchema.safeParse({ ...base, seq: String(model.REPLAY_CAPS.chunks) }).success).toBe(false);
        expect(model.replayQuerySchema.safeParse({ ...base, seq: "-1" }).success).toBe(false);
        expect(model.replayQuerySchema.safeParse({ ...base, enc: "br" }).success).toBe(false);
        expect(model.replayQuerySchema.safeParse({ ...base, u: "x".repeat(301) }).success).toBe(false);
        expect(model.replayQuerySchema.safeParse({ ...base, key: "" }).success).toBe(false);
    });
});

describe("unpacking a chunk", () => {
    const events = [meta(1000), click(1500)];

    it("reads a gzip chunk and a raw one", () => {
        const text = JSON.stringify(events);
        const packed = unpackChunk(gzipSync(text), "gzip");
        expect("events" in packed && packed.events.length).toBe(2);
        const raw = unpackChunk(Buffer.from(text), "raw");
        expect("events" in raw && raw.gzipped.length).toBeGreaterThan(0);
    });

    it("refuses an empty body and one over the size cap", () => {
        expect(unpackChunk(new Uint8Array(0), "gzip")).toEqual({ error: "size" });
        expect(unpackChunk(new Uint8Array(model.REPLAY_CAPS.chunkBytes + 1), "raw")).toEqual({ error: "size" });
    });

    it("does not unpack more than the cap, however small it travelled", () => {
        // A few kilobytes that expand to far more than the cap.
        const bomb = gzipSync(Buffer.alloc(model.REPLAY_CAPS.unpackedBytes + 1024, 0x20));
        expect(bomb.length).toBeLessThan(model.REPLAY_CAPS.chunkBytes);
        expect(unpackChunk(bomb, "gzip")).toEqual({ error: "unreadable" });
    });

    it("refuses what is not events", () => {
        expect(unpackChunk(gzipSync("not json"), "gzip")).toEqual({ error: "unreadable" });
        expect(unpackChunk(gzipSync("{}"), "gzip")).toEqual({ error: "shape" });
        expect(unpackChunk(gzipSync("[]"), "gzip")).toEqual({ error: "shape" });
        expect(unpackChunk(gzipSync(JSON.stringify([{ type: "x", timestamp: 1 }])), "gzip")).toEqual({ error: "shape" });
        expect(unpackChunk(gzipSync(JSON.stringify([{ type: 99, timestamp: 1 }])), "gzip")).toEqual({ error: "shape" });
    });

    it("refuses more events than a chunk may hold", () => {
        const many = Array.from({ length: model.REPLAY_CAPS.chunkEvents + 1 }, (_, index) => idle(index));
        expect(unpackChunk(gzipSync(JSON.stringify(many)), "gzip")).toEqual({ error: "shape" });
    });
});

describe("the caps a recording lives under", () => {
    const state = { startedAt: 1_000_000, chunks: 3, events: 100, bytes: 5000 };
    const chunk = { seq: 3, bytes: 1000, events: 50 };

    it("starts a recording that has nothing yet", () => {
        expect(model.chunkRefusal(null, chunk, 5_000_000)).toBeNull();
    });

    it("keeps accepting inside every cap", () => {
        expect(model.chunkRefusal(state, chunk, 1_000_000 + 60_000)).toBeNull();
    });

    it("stops at thirty minutes, with a minute of grace", () => {
        const limit = model.REPLAY_CAPS.durationMs;
        expect(model.chunkRefusal(state, chunk, state.startedAt + limit + 1000)).toBeNull();
        expect(model.chunkRefusal(state, chunk, state.startedAt + limit + model.REPLAY_CAPS.graceMs + 1)).toBe("time");
    });

    it("stops at the events, the bytes and the chunk count", () => {
        expect(model.chunkRefusal({ ...state, events: model.REPLAY_CAPS.events - 10 }, chunk, state.startedAt)).toBe("events");
        expect(model.chunkRefusal({ ...state, bytes: model.REPLAY_CAPS.bytes - 10 }, chunk, state.startedAt)).toBe("bytes");
        expect(model.chunkRefusal({ ...state, chunks: model.REPLAY_CAPS.chunks }, chunk, state.startedAt)).toBe("chunks");
    });
});

describe("rage and dead clicks", () => {
    it("counts a burst of three clicks on one spot once, as a rage click", () => {
        const signals = model.deriveSignals([meta(0), click(1000), click(1200), click(1400), click(1500), idle(5000)]);
        expect(signals.clicks).toBe(4);
        expect(signals.rageClicks).toBe(1);
        expect(signals.markers.filter((marker) => marker.kind === "rage")).toHaveLength(1);
    });

    it("does not call two clicks, or three far apart or slow, a rage click", () => {
        expect(model.deriveSignals([click(1000), click(1100), idle(9000)]).rageClicks).toBe(0);
        expect(model.deriveSignals([click(1000, 0, 0), click(1100, 500, 500), click(1200, 900, 900), idle(9000)]).rageClicks).toBe(0);
        expect(model.deriveSignals([click(1000), click(2500), click(4000), idle(9000)]).rageClicks).toBe(0);
    });

    it("calls a click the page never answered a dead click", () => {
        const signals = model.deriveSignals([meta(0), click(1000), idle(1400), idle(5000)]);
        expect(signals.deadClicks).toBe(1);
        expect(signals.markers.find((marker) => marker.kind === "dead")?.at).toBe(1000);
    });

    it("does not call a click dead when something changed, scrolled, was typed or loaded after it", () => {
        expect(model.deriveSignals([click(1000), mutation(1300), idle(9000)]).deadClicks).toBe(0);
        const scrolled = { type: 3, timestamp: 1200, data: { source: 3, id: 1, x: 0, y: 80 } };
        expect(model.deriveSignals([click(1000), scrolled, idle(9000)]).deadClicks).toBe(0);
        expect(model.deriveSignals([click(1000), meta(1500), idle(9000)]).deadClicks).toBe(0);
    });

    it("does not call a mutation with nothing in it an answer", () => {
        const empty = { type: 3, timestamp: 1200, data: { source: 0, adds: [], removes: [], texts: [], attributes: [] } };
        expect(model.deriveSignals([click(1000), empty, idle(9000)]).deadClicks).toBe(1);
    });

    it("does not judge a click in the last second, where the answer may not have arrived", () => {
        expect(model.deriveSignals([meta(0), click(9500), idle(9900)]).deadClicks).toBe(0);
    });

    it("does not count a click inside a rage burst as dead as well", () => {
        const signals = model.deriveSignals([click(1000), click(1100), click(1200), idle(9000)]);
        expect(signals.rageClicks).toBe(1);
        expect(signals.deadClicks).toBe(0);
    });

    it("counts pages from the meta events and lists them as markers in time order", () => {
        const signals = model.deriveSignals([click(3000), meta(2000), meta(500), mutation(3100), idle(9000)]);
        expect(signals.pages).toBe(2);
        expect(signals.markers.map((marker) => marker.at)).toEqual([500, 2000, 3000]);
    });
});

describe("cleaning up", () => {
    const day = 86_400_000;

    it("expires a recording past its site's retention and keeps one inside it", () => {
        const now = 100 * day;
        expect(model.replayExpired(now - 31 * day, now, 30)).toBe(true);
        expect(model.replayExpired(now - 29 * day, now, 30)).toBe(false);
        expect(model.replayExpired(now - 29 * day, now, 7)).toBe(true);
    });

    it("removes the oldest until a site fits under its cap, and never the newest", () => {
        const rows = [
            { id: "a", bytes: 400 },
            { id: "b", bytes: 300 },
            { id: "c", bytes: 200 },
            { id: "d", bytes: 500 }
        ];
        expect(model.overCapVictims(rows, 2000)).toEqual([]);
        expect(model.overCapVictims(rows, 1000)).toEqual(["a"]);
        expect(model.overCapVictims(rows, 700)).toEqual(["a", "b"]);
        expect(model.overCapVictims(rows, 600)).toEqual(["a", "b", "c"]);
        expect(model.overCapVictims(rows, 10)).toEqual(["a", "b", "c"]);
    });
});
