/**
 * Heatmap bucketing and aggregation: what the page script adds up, what the server
 * accepts of it, and that the two agree on the grid.
 */

import { describe, expect, it } from "vitest";
import * as model from "@/lib/analytics-heatmap-model";
import { loadClassicScript } from "./classic-script";

const client = loadClassicScript<{
    viewportBucket: (width: number) => string;
    clickCell: (x: number, y: number, width: number) => [number, number] | null;
    moveCell: (x: number, y: number, width: number) => [number, number] | null;
    scrollBucket: (percent: number) => number;
    hash: (text: string) => string;
    pathAllowed: (path: string, list: unknown) => boolean;
    collector: (moves: boolean) => {
        click: (cell: [number, number] | null, hash: string, tag: string) => void;
        move: (cell: [number, number] | null) => void;
        scrolled: (bucket: number) => void;
        snapshot: () => { clicks: number[][]; moves: number[][]; targets: [string, string, number][]; scroll: number };
    };
    consentGranted: (tag: unknown) => boolean;
}>("analytics-heatmap.js");

describe("the page script's buckets", () => {
    it("files a window by its width", () => {
        expect(client.viewportBucket(375)).toBe("mobile");
        expect(client.viewportBucket(767)).toBe("mobile");
        expect(client.viewportBucket(768)).toBe("tablet");
        expect(client.viewportBucket(1023)).toBe("tablet");
        expect(client.viewportBucket(1024)).toBe("desktop");
    });

    it("turns a click into a percent of the page's width and a ten-pixel row", () => {
        expect(client.clickCell(0, 0, 1000)).toEqual([0, 0]);
        expect(client.clickCell(500, 95, 1000)).toEqual([50, Math.floor(95 / model.CLICK_ROW)]);
        expect(client.clickCell(1000, 10, 1000)).toEqual([99, 1]);
        expect(client.clickCell(1500, 10, 1000)).toEqual([99, 1]);
        expect(client.clickCell(-20, 10, 1000)).toEqual([0, 1]);
    });

    it("refuses a click it cannot place", () => {
        expect(client.clickCell(10, 10, 0)).toBeNull();
        expect(client.clickCell(Number.NaN, 10, 800)).toBeNull();
        expect(client.moveCell(10, Number.POSITIVE_INFINITY, 800)).toBeNull();
    });

    it("keeps pointer positions on the coarser grid the server stores", () => {
        const [column, row] = client.moveCell(1000, 99, 1000)!;
        expect(column).toBe(49);
        expect(row).toBe(Math.floor(99 / model.MOVE_ROW));
        expect(model.MOVE_COLUMN).toBe(2);
    });

    it("measures scroll depth in steps of five percent", () => {
        expect(client.scrollBucket(0)).toBe(0);
        expect(client.scrollBucket(4.9)).toBe(0);
        expect(client.scrollBucket(5)).toBe(1);
        expect(client.scrollBucket(100)).toBe(100 / model.SCROLL_STEP);
        expect(client.scrollBucket(250)).toBe(100 / model.SCROLL_STEP);
    });

    it("hashes the same structure to the same eight characters and different ones apart", () => {
        expect(client.hash("div:1>main:1")).toMatch(/^[0-9a-f]{8}$/);
        expect(client.hash("div:1>main:1")).toBe(client.hash("div:1>main:1"));
        expect(client.hash("div:1>main:1")).not.toBe(client.hash("div:2>main:1"));
    });
});

describe("one page view's aggregate", () => {
    it("adds up repeated clicks and keeps the deepest scroll", () => {
        const view = client.collector(false);
        view.click([10, 20], "aaaaaaaa", "button");
        view.click([10, 20], "aaaaaaaa", "button");
        view.click([11, 20], "bbbbbbbb", "a");
        view.scrolled(4);
        view.scrolled(9);
        view.scrolled(2);
        const snapshot = view.snapshot();
        expect(snapshot.clicks).toEqual([
            [10, 20, 2],
            [11, 20, 1]
        ]);
        expect(snapshot.targets).toEqual([
            ["aaaaaaaa", "button", 2],
            ["bbbbbbbb", "a", 1]
        ]);
        expect(snapshot.scroll).toBe(9);
    });

    it("counts pointer positions only when the site asked for them", () => {
        const off = client.collector(false);
        off.move([1, 1]);
        expect(off.snapshot().moves).toEqual([]);
        const on = client.collector(true);
        on.move([1, 1]);
        on.move([1, 1]);
        expect(on.snapshot().moves).toEqual([[1, 1, 2]]);
    });

    it("stops adding new cells at the beat's limit and still counts the ones it has", () => {
        const view = client.collector(false);
        for (let column = 0; column < 100; column++) for (let row = 0; row < 6; row++) view.click([column, row], "", "");
        expect(view.snapshot().clicks.length).toBe(400);
        view.click([0, 0], "", "");
        expect(view.snapshot().clicks[0]).toEqual([0, 0, 2]);
    });
});

describe("consent", () => {
    const tag = (value: string | null) => ({ getAttribute: () => value });
    it("holds until the page says yes when the tag requires consent", () => {
        (globalThis as { window?: unknown }).window = { polaris: {} };
        expect(client.consentGranted(tag("required"))).toBe(false);
        (globalThis as { window?: unknown }).window = { polaris: { consented: true } };
        expect(client.consentGranted(tag("required"))).toBe(true);
    });

    it("is open unless the page says no when the tag does not require it", () => {
        (globalThis as { window?: unknown }).window = { polaris: { consented: false } };
        expect(client.consentGranted(tag(null))).toBe(false);
        (globalThis as { window?: unknown }).window = {};
        expect(client.consentGranted(tag(null))).toBe(true);
    });
});

describe("what the server accepts", () => {
    const beat = { key: "k", url: "/pricing?utm=1", viewport: "desktop" as const, height: 4000 };

    it("takes a well-formed beat and fills what is left out", () => {
        const parsed = model.heatmapBeatSchema.parse({ ...beat, clicks: [[10, 20, 2]], scroll: 7 });
        expect(parsed.moves).toEqual([]);
        expect(parsed.targets).toEqual([]);
    });

    it("refuses cells outside the grid, bad hashes and oversized lists", () => {
        expect(model.heatmapBeatSchema.safeParse({ ...beat, clicks: [[100, 0, 1]] }).success).toBe(false);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, clicks: [[0, 0, 0]] }).success).toBe(false);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, scroll: 21 }).success).toBe(false);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, viewport: "watch" }).success).toBe(false);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, targets: [["not-a-hash", "div", 1]] }).success).toBe(false);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, height: 9_999_999 }).success).toBe(false);
        const many = Array.from({ length: 401 }, (_, index) => [index % 100, Math.floor(index / 100), 1]);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, clicks: many }).success).toBe(false);
        expect(model.heatmapBeatSchema.safeParse({ ...beat, url: "x".repeat(501) }).success).toBe(false);
    });

    it("stores counts: merged clicks, pointer cells only on request, and one scroll step per view", () => {
        const parsed = model.heatmapBeatSchema.parse({ ...beat, clicks: [[10, 20, 2], [10, 20, 3]], moves: [[1, 1, 4]], scroll: 7 });
        expect(model.cellRows(parsed, false)).toEqual([
            { kind: "click", bx: 10, by: 20, count: 5 },
            { kind: "scroll", bx: 7, by: 0, count: 1 }
        ]);
        expect(model.cellRows(parsed, true).some((row) => row.kind === "move" && row.count === 4)).toBe(true);
    });

    it("files a page under its route without the query and with identifiers grouped", () => {
        expect(model.heatmapPath("/pricing?utm_source=x#top")).toEqual({ raw: "/pricing", grouped: "/pricing" });
        expect(model.heatmapPath("blog/42")).toEqual({ raw: "/blog/42", grouped: "/blog/:id" });
    });

    it("collects the pages on the site's list, never one it excludes, and every page when the list is empty", () => {
        expect(model.pathCollected([], [], "/anything")).toBe(true);
        expect(model.pathCollected(["/pricing", "/blog/*"], [], "/blog/post")).toBe(true);
        expect(model.pathCollected(["/pricing", "/blog/*"], [], "/checkout")).toBe(false);
        expect(model.pathCollected([], ["/checkout*"], "/checkout/pay")).toBe(false);
        expect(model.pathCollected(["/checkout/pay"], ["/checkout*"], "/checkout/pay")).toBe(false);
    });

    it("agrees with the page script on which pages are on the list", () => {
        for (const path of ["/pricing", "/blog/post", "/checkout"]) {
            expect(client.pathAllowed(path, ["/pricing", "/blog/*"])).toBe(model.pathCollected(["/pricing", "/blog/*"], [], path));
        }
        expect(client.pathAllowed("/x", [])).toBe(true);
    });
});

describe("reading counts back", () => {
    it("says how many views got at least as far as each step", () => {
        const reach = model.scrollReach([
            { bx: 0, count: 2 },
            { bx: 10, count: 3 },
            { bx: 20, count: 5 }
        ]);
        expect(reach[0]).toEqual({ step: 0, percent: 0, views: 10 });
        expect(reach[10]).toEqual({ step: 10, percent: 50, views: 8 });
        expect(reach[11]!.views).toBe(5);
        expect(reach[20]).toEqual({ step: 20, percent: 100, views: 5 });
    });

    it("keeps a day as a UTC date and drops what is past the horizon", () => {
        const now = Date.UTC(2026, 11, 16, 23, 59);
        expect(model.heatmapDay(now)).toBe("2026-12-16");
        expect(model.heatmapCutoff(now)).toBe("2026-09-17");
    });
});
