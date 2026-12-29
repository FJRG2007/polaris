/**
 * The "one website, one active" quota end to end through the service: the second
 * site is refused, a site over the active quota is added paused, and switching it
 * on waits for a free place.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "0192f0aa-0000-7000-8000-000000000001";

const state = vi.hoisted(() => ({
    quotas: new Map<string, number>(),
    sites: [] as { id: string; scopeType: string; scopeId: string; trackerEnabled: boolean }[]
}));

vi.mock("@polaris/db", () => {
    type Where = { id?: string; trackerEnabled?: boolean };
    const analyticsSite = {
        count: async ({ where }: { where: Where }) =>
            state.sites.filter((site) => !where.trackerEnabled || site.trackerEnabled).length,
        findMany: async () => [],
        findUnique: async ({ where }: { where: Where }) =>
            state.sites.find((site) => site.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
            const site = { id: `site-${state.sites.length}`, ...data } as (typeof state.sites)[number];
            state.sites.push(site);
            return { excludedPaths: "[]", ignoredIps: "[]", hostnames: "[]", ...site };
        },
        update: async ({ where, data }: { where: Where; data: { trackerEnabled: boolean } }) => {
            Object.assign(state.sites.find((site) => site.id === where.id)!, data);
        }
    };
    const db = { analyticsSite, $executeRaw: async () => 0 };
    return {
        prisma: { ...db, $transaction: async (run: (tx: typeof db) => unknown) => run(db) }
    };
});
vi.mock("@polaris/auth", () => ({ quotasFor: async () => state.quotas }));
vi.mock("@/lib/analytics-own-tracker", () => ({ forgetOwnTracker: () => undefined }));

const { createExternalSite, setTrackerEnabled } = await import("../../src/lib/analytics-service");

beforeEach(() => {
    state.quotas = new Map();
    state.sites = [];
});

describe("analytics quotas", () => {
    it("refuses a site past the total", async () => {
        state.quotas.set("analytics.sites", 1);
        await createExternalSite(OWNER, "One", "one.example.test");
        await expect(createExternalSite(OWNER, "Two", "two.example.test")).rejects.toMatchObject({
            limitId: "analytics.sites",
            max: 1
        });
        expect(state.sites).toHaveLength(1);
    });

    it("adds a site paused past the active quota, and switches it on only with room", async () => {
        state.quotas.set("analytics.activeSites", 1);
        await createExternalSite(OWNER, "One", "one.example.test");
        await createExternalSite(OWNER, "Two", "two.example.test");
        expect(state.sites.map((site) => site.trackerEnabled)).toEqual([true, false]);
        await expect(setTrackerEnabled("site-1", true)).rejects.toMatchObject({
            limitId: "analytics.activeSites"
        });
        await setTrackerEnabled("site-0", false);
        await setTrackerEnabled("site-1", true);
        expect(state.sites.map((site) => site.trackerEnabled)).toEqual([false, true]);
    });

    it("counts nothing for an account with no quota", async () => {
        await createExternalSite(OWNER, "One", "one.example.test");
        await createExternalSite(OWNER, "Two", "two.example.test");
        expect(state.sites).toHaveLength(2);
    });
});
