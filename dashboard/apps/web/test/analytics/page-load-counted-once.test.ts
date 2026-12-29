/**
 * A full page load on a site with the script on it reaches analytics twice: in the
 * edge's access log and as the script's own beat. The logged one stands down when
 * the beat for the same load is already stored.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const events = vi.hoisted(() => ({
    rows: [] as { id: string; sessionId: string; kind: string; path: string; at: Date }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        analyticsEvent: {
            findFirst: async ({ where }: { where: { sessionId: string; kind: string; path: string; at: { gte: Date; lte: Date } } }) =>
                events.rows.find(
                    (row) =>
                        row.sessionId === where.sessionId &&
                        row.kind === where.kind &&
                        row.path === where.path &&
                        row.at >= where.at.gte &&
                        row.at <= where.at.lte
                ) ?? null
        }
    }
}));

const { trackerCountedLoad } = await import("@/lib/analytics-page-load");

const LOAD = Date.parse("2026-12-29T21:00:00.000Z");

beforeEach(() => {
    events.rows = [];
});

describe("a logged page load", () => {
    it("is already counted when the script's view of it landed a moment later", async () => {
        events.rows.push({ id: "e1", sessionId: "s1", kind: "pageview", path: "/chat", at: new Date(LOAD + 1_500) });
        expect(await trackerCountedLoad({ sessionId: "s1", path: "/chat", at: LOAD })).toBe(true);
    });

    it("counts on a site without the script, where no view was stored", async () => {
        expect(await trackerCountedLoad({ sessionId: "s1", path: "/chat", at: LOAD })).toBe(false);
    });

    it("counts when the stored view is another page, another visit or long before", async () => {
        events.rows.push(
            { id: "e1", sessionId: "s1", kind: "pageview", path: "/home", at: new Date(LOAD + 1_000) },
            { id: "e2", sessionId: "s2", kind: "pageview", path: "/chat", at: new Date(LOAD + 1_000) },
            { id: "e3", sessionId: "s1", kind: "pageview", path: "/chat", at: new Date(LOAD - 600_000) },
            { id: "e4", sessionId: "s1", kind: "event", path: "/chat", at: new Date(LOAD + 1_000) }
        );
        expect(await trackerCountedLoad({ sessionId: "s1", path: "/chat", at: LOAD })).toBe(false);
    });
});
