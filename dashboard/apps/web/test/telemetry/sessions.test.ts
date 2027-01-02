/** Session reports, as the SDKs send them, turned into release counts. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { crashFree, readSessions } = await import("@/lib/telemetry/sessions");

const attrs = { release: "2.0.0" };

describe("session items", () => {
    it("counts a session once when it starts and its crash once when it happens", () => {
        const batch = new Map();
        readSessions(batch, "session", { sid: "a", did: "ana", init: true, status: "ok", attrs });
        readSessions(batch, "session", { sid: "a", did: "ana", status: "exited", attrs });
        readSessions(batch, "session", { sid: "b", did: "ben", init: true, status: "ok", attrs });
        readSessions(batch, "session", { sid: "b", did: "ben", status: "crashed", attrs });
        const counts = batch.get("2.0.0");
        expect([counts.total, counts.crashed, counts.users.size]).toEqual([2, 1, 2]);
        expect([...counts.users.values()].sort()).toEqual([false, true]);
        expect([...counts.users.keys()]).not.toContain("ana");
    });

    it("adds up aggregated buckets and ignores what names no release", () => {
        const batch = new Map();
        readSessions(batch, "sessions", { attrs, aggregates: [{ exited: 8, errored: 1, crashed: 1 }, { exited: -5 }] });
        readSessions(batch, "sessions", { attrs: {}, aggregates: [{ exited: 3 }] });
        expect(batch.size).toBe(1);
        expect(batch.get("2.0.0")).toMatchObject({ total: 10, crashed: 1 });
    });

    it("takes a handful of releases from one request, however many it names", () => {
        const batch = new Map();
        for (let at = 0; at < 50; at++)
            readSessions(batch, "session", { init: true, attrs: { release: `r${at}` } });
        expect(batch.size).toBe(5);
    });

    it("never rounds a crash away", () => {
        expect(crashFree(1_000_000, 1)).toBe(99.9);
        expect(crashFree(4, 1)).toBe(75);
        expect(crashFree(0, 0)).toBeNull();
    });
});
