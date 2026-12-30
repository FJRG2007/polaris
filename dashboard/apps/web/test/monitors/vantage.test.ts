import { describe, expect, it } from "vitest";
import {
    judgePlace,
    readPlaces,
    together,
    type PlaceResult
} from "../../src/lib/monitors/vantage";
import type { CheckSpec } from "../../src/lib/monitors/checks";

const spec = { kind: "http", target: "https://example.test", expectStatus: null } as CheckSpec;
const place = (ok: boolean | null, latencyMs: number | null = null): PlaceResult => ({
    id: String(Math.random()),
    name: "vps",
    ok,
    latencyMs,
    error: ok === false ? "network" : null
});
const up = { ok: true, latencyMs: 12, error: null };
const down = { ok: false, latencyMs: null, error: "refused" as const };

describe("a check made from several places", () => {
    it("is down only when most of the places that could tell say so", () => {
        expect(together(up, [])).toBe(up);
        expect(together(down, [])).toBe(down);
        expect(together(up, [place(false)])).toBe(up);
        expect(together(up, [place(false), place(false)])).toMatchObject({
            ok: false,
            error: "network"
        });
        expect(together(down, [place(true, 90), place(true, 40)])).toEqual({
            ok: true,
            latencyMs: 40,
            error: null
        });
        expect(together(down, [place(true), place(false)])).toBe(down);
        // Places that could not tell do not vote.
        expect(together(down, [place(null), place(null)])).toBe(down);
        expect(together(up, [place(false), place(null)])).toBe(up);
    });

    it("judges a status only for a plain read, and leaves a followed redirect alone", () => {
        const said = (status: number | null) => ({
            id: "a",
            name: "vps",
            answer: { verdict: "up" as const, ms: 5, status }
        });
        expect(judgePlace(spec, said(200)).ok).toBe(true);
        expect(judgePlace(spec, said(503))).toMatchObject({ ok: false, error: "status" });
        expect(judgePlace({ ...spec, headers: "X-Key: a" }, said(401)).ok).toBe(true);
        expect(
            judgePlace({ ...spec, expectStatus: 200, followRedirects: true }, said(301)).ok
        ).toBe(true);
        expect(judgePlace({ ...spec, expectStatus: 200 }, said(301)).ok).toBe(false);
        expect(judgePlace(spec, said(null)).ok).toBe(true);
        expect(judgePlace(spec, { id: "a", name: "vps", answer: null }).ok).toBeNull();
    });

    it("reads back what a run kept, and nothing from what it cannot read", () => {
        const kept = [place(true, 5)];
        expect(readPlaces(JSON.stringify(kept))).toEqual(kept);
        expect(readPlaces(null)).toEqual([]);
        expect(readPlaces("{")).toEqual([]);
        expect(readPlaces("[{}]")).toEqual([]);
    });
});
