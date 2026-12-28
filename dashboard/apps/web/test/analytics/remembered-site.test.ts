/**
 * Opening Analytics with nothing named lands on the site last open - unless that
 * site has gone or been taken away, in which case the reader lands on their
 * default instead of on "That is not yours to look at".
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SERVICE = "0192f0aa-0000-7000-8000-0000000000d1";

const state = vi.hoisted(() => ({
    cookie: undefined as string | undefined,
    reached: new Set<string>()
}));

vi.mock("next/headers", () => ({
    cookies: async () => ({ get: () => (state.cookie ? { value: state.cookie } : undefined) })
}));
vi.mock("@/app/(app)/analytics/analytics-view", () => ({ AnalyticsView: () => null }));
vi.mock("@/lib/apps/require-installed", () => ({ requireInstalledApp: vi.fn(async () => undefined) }));
vi.mock("@/app/(app)/analytics/reader", () => ({
    requireAnalyticsReader: vi.fn(async () => ({ user: { id: "u1" }, lent: null })),
    operatesAnalytics: vi.fn(async () => true),
    seesPolarisSite: vi.fn(async () => true)
}));
vi.mock("@/app/(app)/analytics/site-access", () => ({
    siteAccess: vi.fn(async (_user: string, _operator: boolean, scope: string, id: string) =>
        state.reached.has(`${scope}:${id}`) ? { site: {}, level: "own", canExport: true, shared: false } : null
    )
}));

const { renderAnalyticsPage } = await import("@/app/(app)/analytics/analytics-page");

async function landing(search: Record<string, string> = {}) {
    const element = (await renderAnalyticsPage(Promise.resolve(search), "overview")) as {
        props: { scope: string; siteId: string };
    };
    return { scope: element.props.scope, siteId: element.props.siteId };
}

describe("the site Analytics opens on", () => {
    beforeEach(() => {
        state.cookie = undefined;
        state.reached = new Set(["polaris:"]);
    });

    it("is the one last open while the reader still reaches it", async () => {
        state.cookie = `application:${SERVICE}`;
        state.reached.add(`application:${SERVICE}`);
        expect(await landing()).toEqual({ scope: "application", siteId: SERVICE });
    });

    it("falls back to the default when the remembered site is no longer theirs", async () => {
        state.cookie = `application:${SERVICE}`;
        expect(await landing()).toEqual({ scope: "polaris", siteId: "" });
    });

    it("keeps a site named in the address as written, so a stale link still says why", async () => {
        expect(await landing({ scope: "application", id: SERVICE })).toEqual({
            scope: "application",
            siteId: SERVICE
        });
    });
});
