/**
 * Per-site access in Analytics: a site shared to view reads its numbers and
 * reports but changes nothing; shared to edit it may also run the tracker,
 * reports, ignore rules and wipe the history; without either nothing is read,
 * not even through the export route. Sharing on stays with whoever configures.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const APP = "0192f0aa-0000-7000-8000-0000000000d1";
const REPORT = "0192f0aa-0000-7000-8000-0000000000e1";
/** The record Polaris's own numbers live under, which a grant on them names. */
const POLARIS_RECORD = "0192f0aa-0000-7000-8000-0000000000a1";

const state = vi.hoisted(() => ({
    limit: null as Map<string, Set<string>> | null,
    granted: new Map<string, string>(),
    configures: false,
    manages: false,
    operator: false
}));
const service = vi.hoisted(() => ({
    setAnalyticsSettings: vi.fn(async () => undefined),
    setTrackerEnabled: vi.fn(async () => undefined),
    rotateTrackerKey: vi.fn(async () => "new-key"),
    setSiteRules: vi.fn(async () => undefined)
}));
const reports = vi.hoisted(() => ({
    saveReport: vi.fn(async () => "0192f0aa-0000-7000-8000-0000000000e1"),
    deleteReport: vi.fn(async () => true),
    resetSiteData: vi.fn(async () => undefined),
    listReports: vi.fn(async () => []),
    previousPeriod: vi.fn(async () => null),
    funnel: vi.fn(async () => [])
}));

vi.mock("@polaris/auth", () => ({ scopeFor: vi.fn(async () => state.limit) }));
vi.mock("@polaris/db", () => ({
    prisma: {
        application: {
            findUnique: vi.fn(async () => ({ id: APP, name: "shop" })),
            findMany: vi.fn(async () => [{ id: APP, name: "shop" }])
        },
        domain: { findMany: vi.fn(async () => []) },
        analyticsSite: { findMany: vi.fn(async () => []) },
        analyticsSession: { groupBy: vi.fn(async () => []) },
        telemetryProject: { findMany: vi.fn(async () => []) }
    }
}));
vi.mock("@/lib/access/grants", () => ({
    grantedSubjects: vi.fn(async () => new Map(state.granted))
}));
vi.mock("@/lib/session", () => ({
    requireUser: vi.fn(async () => ({ id: "reader", isAdmin: false })),
    sessionCan: vi.fn(async () => state.manages),
    userHasManage: vi.fn(async () => state.operator),
    requirePermission: vi.fn(async () => {
        if (!state.operator) throw new Error("denied");
        return { id: "reader", isAdmin: false };
    })
}));
vi.mock("@/lib/deploy-service", () => ({
    listProjectScopes: vi.fn(async () => []),
    visibleApplication: vi.fn(async () => null)
}));
vi.mock("@/lib/deploy-project-access", () => ({
    requireApplicationAccess: vi.fn(async () => {
        if (!state.configures) throw new Error("no");
    })
}));
vi.mock("@/lib/analytics-service", () => ({
    ensureAnalyticsSite: vi.fn(async (type: string, id: string, name: string) => ({
        id: `site-${id}`,
        scopeType: type,
        name
    })),
    readAnalytics: vi.fn(async () => ({ from: 0, to: 1, source: "raw" })),
    recentVisits: vi.fn(async () => []),
    getAnalyticsSettings: vi.fn(async () => ({})),
    ownedExternalSites: vi.fn(async () => []),
    findExternalSite: vi.fn(async () => null),
    externalSiteOwner: vi.fn(() => null),
    polarisSiteRecordId: vi.fn(async () => POLARIS_RECORD),
    holdsPolarisSite: vi.fn(async (held: ReadonlySet<string>) => held.has(POLARIS_RECORD)),
    ...service
}));
vi.mock("@/lib/analytics-recordings", () => ({
    resetSiteRecordings: vi.fn(async () => undefined)
}));
vi.mock("@/lib/analytics-annotations", () => ({ annotationsBetween: async () => [], deploysBetween: async () => [] }));
vi.mock("@/lib/analytics-reports", () => ({ ...reports, sessionWhere: () => ({}) }));
vi.mock("@/lib/domain-edge", () => ({ dashboardHosts: async () => ["polaris.test"] }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/download-ticket", () => ({ downloadTicketHeaders: () => ({}) }));

const actions = await import("@/app/(app)/analytics/actions");
const scope = { scopeType: "application", scopeId: APP };
const funnel = JSON.stringify({
    kind: "funnel",
    definition: {
        steps: [
            { type: "path", value: "/" },
            { type: "event", value: "signup" }
        ],
        windowMinutes: 60
    }
});

async function writes() {
    return [
        await actions.setTrackerEnabledAction({ ...scope, enabled: true }),
        await actions.rotateTrackerKeyAction(scope),
        await actions.setSiteRulesAction({
            ...scope,
            rules: { excludedPaths: ["/admin*"], ignoredIps: [] }
        }),
        await actions.resetSiteDataAction(scope),
        await actions.saveAnalyticsReportAction({
            ...scope,
            report: {
                kind: "goal",
                name: "Signed up",
                definition: { type: "event", value: "signup" }
            }
        }),
        await actions.deleteAnalyticsReportAction({ ...scope, id: REPORT })
    ];
}

beforeEach(() => {
    vi.clearAllMocks();
    state.granted = new Map();
    state.configures = false;
    state.manages = false;
    state.operator = false;
    state.limit = null;
});

describe("analytics per-site access", () => {
    it("reads nothing without a grant, through actions or the export route", async () => {
        state.granted = new Map([["some-other-app", "view"]]);
        expect(await actions.getAnalyticsOverviewAction({ ...scope, range: "24h" })).toEqual({
            error: "errors.notYoursToSee"
        });
        expect(
            await actions.runAnalyticsReportAction({ ...scope, range: "24h", request: funnel })
        ).toEqual({ error: "errors.notYoursToSee" });
        const { GET } = await import("@/app/api/analytics/export/route");
        const response = await GET(
            new Request(
                `https://polaris.test/api/analytics/export?scopeType=application&scopeId=${APP}&range=24h`
            )
        );
        expect(response.status).toBe(404);
        expect(reports.funnel).not.toHaveBeenCalled();
    });

    it("lets a viewer read and run reports, and change nothing", async () => {
        state.granted = new Map([[APP, "view"]]);
        expect(await actions.getAnalyticsOverviewAction({ ...scope, range: "24h" })).toMatchObject({
            level: "view",
            shared: true,
            canShare: false
        });
        expect(
            await actions.runAnalyticsReportAction({ ...scope, range: "24h", request: funnel })
        ).toMatchObject({ kind: "funnel" });
        for (const result of await writes()) expect(result.error).toBe("errors.notYoursToChange");
        expect(service.setTrackerEnabled).not.toHaveBeenCalled();
        expect(service.setSiteRules).not.toHaveBeenCalled();
        expect(reports.resetSiteData).not.toHaveBeenCalled();
        expect(reports.saveReport).not.toHaveBeenCalled();
        expect(reports.deleteReport).not.toHaveBeenCalled();
    });

    it("lets an editor change the site, but not share it on", async () => {
        state.granted = new Map([[APP, "edit"]]);
        expect(await actions.getAnalyticsOverviewAction({ ...scope, range: "24h" })).toMatchObject({
            level: "edit",
            canShare: false
        });
        for (const result of await writes()) expect(result.error).toBeUndefined();
        expect(service.setTrackerEnabled).toHaveBeenCalledWith(`site-${APP}`, true);
        expect(service.setSiteRules).toHaveBeenCalledWith(`site-${APP}`, {
            excludedPaths: ["/admin*"],
            ignoredIps: []
        });
        expect(reports.resetSiteData).toHaveBeenCalledWith(`site-${APP}`);
    });

    it("lets whoever configures the service own it", async () => {
        state.configures = true;
        state.manages = true;
        expect(await actions.getAnalyticsOverviewAction({ ...scope, range: "24h" })).toMatchObject({
            level: "own",
            canShare: true,
            shared: false
        });
    });

    it("refuses a malformed report or rule set even from an editor", async () => {
        state.granted = new Map([[APP, "edit"]]);
        expect(
            await actions.runAnalyticsReportAction({
                ...scope,
                range: "24h",
                request: '{"kind":"funnel"}'
            })
        ).toEqual({ error: "errors.report" });
        expect(
            await actions.setSiteRulesAction({
                ...scope,
                rules: { excludedPaths: ["no-slash"], ignoredIps: [] }
            })
        ).toEqual({ error: "errors.rules" });
        expect(service.setSiteRules).not.toHaveBeenCalled();
    });

    it("lists a site shared with somebody", async () => {
        state.granted = new Map([[APP, "edit"]]);
        expect((await actions.listAnalyticsSitesAction()).sites).toEqual([
            { id: APP, label: "shop" }
        ]);
    });

    it("lets an operator hand Polaris's own traffic to somebody, who reads it and cannot pass it on", async () => {
        const polaris = { scopeType: "polaris", scopeId: "", range: "24h" };
        state.granted = new Map([[APP, "edit"]]);
        expect(await actions.getAnalyticsOverviewAction(polaris)).toEqual({
            error: "errors.notYoursToSee"
        });

        state.granted = new Map([[POLARIS_RECORD, "view"]]);
        expect(await actions.getAnalyticsOverviewAction(polaris)).toMatchObject({
            level: "view",
            shared: true,
            canShare: false
        });

        state.granted = new Map();
        state.operator = true;
        state.manages = true;
        expect(await actions.getAnalyticsOverviewAction(polaris)).toMatchObject({
            level: "own",
            canShare: true,
            shared: false
        });
    });

    it("never lists Polaris's own record as a service", async () => {
        state.granted = new Map([
            [POLARIS_RECORD, "view"],
            [APP, "view"]
        ]);
        const { prisma } = await import("@polaris/db");
        vi.mocked(prisma.application.findMany).mockResolvedValueOnce([
            { id: APP, name: "shop" }
        ] as never);
        expect((await actions.listAnalyticsSitesAction()).sites).toEqual([
            { id: APP, label: "shop" }
        ]);
    });

    it("exports a site run elsewhere, not only services and Polaris", async () => {
        state.granted = new Map([[APP, "view"]]);
        const { GET } = await import("@/app/api/analytics/export/route");
        const external = "0192f0aa-0000-7000-8000-0000000000f1:0123456789ab";
        const response = await GET(
            new Request(
                `https://polaris.test/api/analytics/export?scopeType=external&scopeId=${external}&range=24h`
            )
        );
        // Asked of the site's access like any other, not refused as a malformed request.
        expect(response.status).toBe(404);
    });
});

describe("analytics limited to some sites", () => {
    const OTHER = "0192f0aa-0000-7000-8000-0000000000d2";
    const exportUrl = (id: string) =>
        `https://polaris.test/api/analytics/export?scopeType=application&scopeId=${id}&range=24h&format=csv`;
    const limit = (...features: string[]) => new Map([[`application:${APP}`, new Set(features)]]);

    beforeEach(() => {
        // Everything else would let them in: the limit has to be what refuses.
        state.configures = true;
        state.manages = true;
        state.operator = true;
    });

    it("opens the allowed site and refuses every other, whatever else they hold", async () => {
        state.limit = limit("view");
        expect(await actions.getAnalyticsOverviewAction({ ...scope, range: "24h" })).toMatchObject({
            level: "view",
            canShare: false,
            canExport: false
        });
        const refused = { error: "errors.notYoursToSee" };
        const other = { scopeType: "application", scopeId: OTHER };
        expect(await actions.getAnalyticsOverviewAction({ ...other, range: "24h" })).toEqual(
            refused
        );
        expect(await actions.setTrackerEnabledAction({ ...other, enabled: true })).toEqual(refused);
        expect(
            await actions.getAnalyticsOverviewAction({
                scopeType: "polaris",
                scopeId: "",
                range: "24h"
            })
        ).toEqual(refused);
        for (const result of await writes()) expect(result.error).toBe("errors.notYoursToChange");
        expect(service.setTrackerEnabled).not.toHaveBeenCalled();
    });

    it("exports only where export was given", async () => {
        const { GET } = await import("@/app/api/analytics/export/route");
        state.limit = limit("view", "edit");
        expect((await GET(new Request(exportUrl(APP)))).status).toBe(403);
        expect((await GET(new Request(exportUrl(OTHER)))).status).toBe(404);
    });

    it("lists only the sites the limit names", async () => {
        state.limit = limit("view");
        const { prisma } = await import("@polaris/db");
        const { listProjectScopes } = await import("@/lib/deploy-service");
        expect((await actions.listAnalyticsSitesAction()).sites).toEqual([
            { id: APP, label: "shop" }
        ]);
        expect(listProjectScopes).not.toHaveBeenCalled();
        expect(prisma.application.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { id: { in: [APP] } } })
        );
    });

    it("shows the Websites list without the sites left out, Polaris included", async () => {
        state.limit = limit("view");
        const { prisma } = await import("@polaris/db");
        vi.mocked(prisma.application.findMany).mockResolvedValue([
            { id: APP, name: "shop", environment: { projectId: "project" } }
        ] as never);
        const page = await actions.pageAnalyticsSitesAction({});
        expect(page).toMatchObject({ rows: [{ id: APP, canShare: false, canEdit: false }] });
        expect("rows" in page && page.rows).toHaveLength(1);
    });

    it("leaves the instance's settings to an operator nobody limited", async () => {
        const settings = { ingestEdgeLog: false, countBots: false, retentionDays: 30 };
        for (const held of [limit("view", "export", "edit", "manage"), new Map()]) {
            state.limit = held;
            expect(await actions.setAnalyticsSettingsAction(settings)).toEqual({
                error: "errors.notYoursToChange"
            });
        }
        expect(service.setAnalyticsSettings).not.toHaveBeenCalled();
        state.limit = limit("view");
        expect(await actions.getAnalyticsOverviewAction({ ...scope, range: "24h" })).toMatchObject({
            canOperate: false
        });
        state.limit = null;
        expect(await actions.setAnalyticsSettingsAction(settings)).toEqual({});
        expect(service.setAnalyticsSettings).toHaveBeenCalled();
    });

    it("adds no site of their own", async () => {
        state.limit = limit("view", "edit", "manage");
        expect(await actions.createExternalSiteAction({ name: "x", hostname: "x.test" })).toEqual({
            error: "errors.notYoursToChange"
        });
    });
});
