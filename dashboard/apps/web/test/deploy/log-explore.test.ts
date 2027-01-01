/** Reading a log as data: fields, facets, bars over time and the lines around a match. */

import { parseLog } from "@/lib/log-lines";
import * as explore from "@/lib/log-explore";
import { describe, expect, it } from "vitest";

const fields = (text: string) => Object.fromEntries(explore.logFields(text));

describe("fields", () => {
    it("reads JSON lines, one level down, with or without the container's name", () => {
        const line = '{"level":"info","http":{"status":502,"deep":{"x":1}},"ok":true,"gone":null,"list":[1]}';
        expect(fields(line)).toEqual({ level: "info", "http.status": "502", ok: "true" });
        expect(fields(`[shop-web-1] ${line}`)["http.status"]).toBe("502");
    });

    it("reads key=value lines, and leaves a sentence alone", () => {
        expect(fields('level=warn route="/pay now" status=500')).toEqual({ level: "warn", route: "/pay now", status: "500" });
        expect(fields("set NODE_ENV=production")).toEqual({});
        expect(fields("{not json")).toEqual({});
    });

    it("cannot be tricked by a line that names a built-in", () => {
        expect(explore.logFacets([{ text: '{"__proto__":"a","b":"1"}' }, { text: '{"constructor":"a","b":"2"}' }]).map((f) => f.key)).toEqual(["b"]);
        expect(explore.matchesFields("a=1 b=2", { constructor: ["a"] })).toBe(false);
    });

    it("offers the ones worth picking from, most frequent value first", () => {
        const lines = Array.from({ length: 90 }, (_, n) => ({
            text: JSON.stringify({ msg: `m${n}`, id: `r${n}`, route: n % 3 ? "/a" : "/b", app: "shop" })
        }));
        expect(explore.logFacets(lines)).toEqual([
            { key: "route", values: [{ value: "/a", count: 60 }, { value: "/b", count: 30 }] }
        ]);
    });

    it("narrows by any value of a field and every field", () => {
        const line = "route=/a status=500";
        expect(explore.matchesFields(line, { status: ["500", "502"], route: ["/a"] })).toBe(true);
        expect(explore.matchesFields(line, { status: ["500"], route: ["/b"] })).toBe(false);
        expect(explore.matchesFields("plain", {})).toBe(true);
    });

    it("switches a value on and off", () => {
        const one = explore.toggleField({}, "a", "1");
        const two = explore.toggleField(one, "a", "2");
        expect(two).toEqual({ a: ["1", "2"] });
        expect(explore.toggleField(explore.toggleField(two, "a", "1"), "a", "2")).toEqual({});
    });
});

describe("over time", () => {
    const at = (second: number) => `2026-12-30T10:00:${String(second).padStart(2, "0")}Z`;

    it("counts each level in its bar, and a line without a stamp with the one above", () => {
        const entries = parseLog([`${at(0)} started`, "plain", `${at(9)} error: no`].join("\n"));
        const bars = explore.logBars(entries, explore.entryTimes(entries), 3);
        expect(bars.map(({ error, info }) => [error, info])).toEqual([[0, 2], [0, 0], [1, 0]]);
        expect(bars[0]!.from).toBe(Date.parse(at(0)));
        expect(bars[2]!.to).toBeGreaterThan(Date.parse(at(9)));
    });

    it("draws nothing without stamps, or for one moment", () => {
        for (const log of ["a\nb", `${at(1)} a\n${at(1)} b`, ""]) {
            const entries = parseLog(log);
            expect(explore.logBars(entries, explore.entryTimes(entries))).toEqual([]);
        }
    });
});

describe("around a match", () => {
    it("shows each line once, and stops at the ends", () => {
        expect(explore.withSurrounding([0, 3, 9], 2, 10)).toEqual([0, 1, 2, 3, 4, 5, 7, 8, 9]);
        expect(explore.withSurrounding([], 2, 10)).toEqual([]);
    });
});

describe("a saved search", () => {
    it("needs a name and something the viewer can apply", () => {
        const search = { query: "timeout", levels: ["error"], fields: { route: ["/a"] } };
        expect(explore.logSearchInputSchema.parse({ name: "  Slow   pay ", search })).toEqual({ name: "Slow pay", search });
        expect(explore.logSearchInputSchema.safeParse({ name: " ", search }).success).toBe(false);
        expect(explore.logSearchInputSchema.safeParse({ name: "x", search: { ...search, levels: [] } }).success).toBe(false);
    });
});
