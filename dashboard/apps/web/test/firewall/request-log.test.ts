/**
 * Looking through the edge's log: what a search keeps, and that pages neither repeat
 * nor skip a request while the log keeps growing.
 */

import { describe, expect, it } from "vitest";
import type { HttpLogEntry } from "@polaris/deploy";
import { pageRequests, type RequestFilter } from "../../src/lib/firewall/request-log";

const ALL: RequestFilter = { text: "", method: "all", outcome: "all", from: 0 };

const entry = (over: Partial<HttpLogEntry> = {}): HttpLogEntry => ({
    time: "2026-03-10T10:00:00Z",
    ip: "203.0.113.4",
    method: "GET",
    path: "/",
    status: 200,
    host: "shop.example.com",
    router: null,
    bytes: 10,
    referer: null,
    userAgent: "Mozilla/5.0",
    durationMs: 12,
    ...over
});

const find = (entries: HttpLogEntry[], filter: Partial<RequestFilter>) =>
    pageRequests(entries, { ...ALL, ...filter }, null, () => null).requests.map((one) => one.path);

describe("what a search keeps", () => {
    const log = [
        entry({ path: "/a" }),
        entry({ path: "/b", method: "POST", status: 403 }),
        entry({ path: "/c", status: 429, ip: "198.51.100.7" }),
        entry({ path: "/d", status: 502, durationMs: 1500, userAgent: "curl/8" }),
        entry({ path: "/e", status: 301, durationMs: null, host: null }),
        entry({ path: "/no-time", time: null })
    ];

    it("reads words against the whole request", () => {
        expect(find(log, { text: "CURL 502" })).toEqual(["/d"]);
        expect(find(log, { text: "shop.example.com/b" })).toEqual(["/b"]);
        expect(find(log, { text: "198.51" })).toEqual(["/c"]);
        expect(find(log, { text: "curl 200" })).toEqual([]);
    });

    it("narrows by method and by answer", () => {
        expect(find(log, { method: "POST" })).toEqual(["/b"]);
        expect(find(log, { outcome: "refused" })).toEqual(["/b", "/c"]);
        expect(find(log, { outcome: "4xx" })).toEqual(["/b", "/c"]);
        expect(find(log, { outcome: "5xx" })).toEqual(["/d"]);
        expect(find(log, { outcome: "slow" })).toEqual(["/d"]);
    });

    it("leaves out what is older than the window", () => {
        const from = Date.parse("2026-03-10T09:00:00Z");
        expect(find([entry({ path: "/old", time: "2026-03-10T08:59:59Z" }), entry()], { from })).toEqual(["/"]);
    });
});

describe("pages", () => {
    // Written as they finished, so not in the order they began, with several at once.
    const log = Array.from({ length: 25 }, (_, index) =>
        entry({
            path: `/${index}`,
            time: `2026-03-10T10:00:${String(Math.floor(((index * 7) % 25) / 6)).padStart(2, "0")}Z`
        })
    );

    it("goes through everything once, newest first, while more arrives", () => {
        const seen: string[] = [];
        const times: string[] = [];
        let cursor: string | null = null;
        let grown = log;
        do {
            const page = pageRequests(grown, ALL, cursor, () => "ES", 4);
            seen.push(...page.requests.map((one) => one.path));
            times.push(...page.requests.map((one) => one.time));
            cursor = page.next;
            grown = [...grown, entry({ path: "/late", time: "2026-03-10T11:00:00Z" })];
        } while (cursor);
        expect(seen).toHaveLength(25);
        expect(new Set(seen).size).toBe(25);
        expect(times).toEqual([...times].sort().reverse());
    });

    it("starts over on a cursor it did not write", () => {
        const first = pageRequests(log, ALL, null, () => null, 4);
        expect(pageRequests(log, ALL, "'; drop", () => null, 4)).toEqual(first);
    });
});
