/**
 * The server side of "Turn on" on an empty heatmaps or recordings screen: it needs
 * `edit` on the site, refuses a feature it does not know, switches on only the one
 * feature from the stored row (not a cached copy), keeps every other switch, and
 * records it once.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const SITE = "0192f0aa-0000-7000-8000-0000000000f1";

const state = vi.hoisted(() => ({ level: "edit" as "view" | "edit" | "own" | null, stored: "{}", collecting: true }));
const analyticsService = vi.hoisted(() => ({ setTrackerEnabled: vi.fn(async (_siteId: string, _on: boolean) => undefined) }));
const db = vi.hoisted(() => ({
    queryRaw: vi.fn(async () => []),
    findUnique: vi.fn(async () => ({ trackerOptions: "{}" })),
    update: vi.fn(
        async (_args: { where: { id: string }; data: { trackerOptions: string } }) => undefined
    )
}));
const audit = vi.hoisted(() => ({ recordAudit: vi.fn(async () => undefined) }));

vi.mock("@polaris/db", () => {
    const tx = {
        $queryRaw: db.queryRaw,
        analyticsSite: { findUnique: db.findUnique, update: db.update }
    };
    return {
        prisma: {
            $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
            analyticsSite: { findUnique: db.findUnique, update: db.update }
        }
    };
});
vi.mock("@/lib/analytics-service", () => analyticsService);
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_DB_PROVIDER: "postgresql" }) }));
vi.mock("@/lib/session", () => ({ userHasManage: vi.fn(async () => false) }));
vi.mock("@/lib/audit-service", () => audit);
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/app/(app)/analytics/reader", () => ({
    requireAnalyticsReader: vi.fn(async () => ({ user: { id: "editor" } }))
}));
vi.mock("@/app/(app)/analytics/site-access", () => {
    const rank = { view: 0, edit: 1, own: 2 } as const;
    return {
        allows: (level: keyof typeof rank, needed: keyof typeof rank) =>
            rank[level] >= rank[needed],
        siteAccess: vi.fn(async () =>
            state.level
                ? { level: state.level, site: { id: SITE, hostnames: ["shop.test"], trackerEnabled: state.collecting } }
                : null
        )
    };
});

const actions = await import("@/app/(app)/analytics/recording-actions");
const options = await import("@/lib/analytics-tracker-options");
const scope = { scopeType: "external", scopeId: "site-1" } as const;

function written(): Record<string, unknown> {
    const call = db.update.mock.calls.at(-1);
    if (!call) throw new Error("nothing written");
    return JSON.parse(call[0].data.trackerOptions) as Record<string, unknown>;
}

beforeEach(() => {
    vi.clearAllMocks();
    state.level = "edit";
    state.stored = "{}";
    state.collecting = true;
    db.findUnique.mockImplementation(async () => ({ trackerOptions: state.stored }));
});

describe("turning heatmaps or recordings on from their own screen, on the server", () => {
    it("switches the one feature on from the stored row, keeping every other switch", async () => {
        await options.readTrackerOptions(SITE);
        state.stored = JSON.stringify({ doNotTrack: true, excludeSearch: true, replaySample: 25 });
        expect(await actions.turnOnRecordingAction({ ...scope, feature: "heatmaps" })).toEqual({});
        expect(db.queryRaw).toHaveBeenCalledTimes(1);
        expect(db.update).toHaveBeenCalledTimes(1);
        expect(written()).toMatchObject({
            heatmaps: true,
            replay: false,
            doNotTrack: true,
            excludeSearch: true,
            replaySample: 25
        });
        expect((await options.readTrackerOptions(SITE)).heatmaps).toBe(true);
        expect(audit.recordAudit).toHaveBeenCalledWith(
            expect.objectContaining({
                actorId: "editor",
                action: "analytics.site.tracker",
                targetId: SITE
            })
        );
    });

    it("also starts collecting when the site refuses the script's beats, so the feature can fill", async () => {
        state.collecting = false;
        expect(await actions.turnOnRecordingAction({ ...scope, feature: "replay" })).toEqual({});
        expect(analyticsService.setTrackerEnabled).toHaveBeenCalledWith(SITE, true);
        expect(written()).toMatchObject({ replay: true });
    });

    it("leaves collecting alone when it is on", async () => {
        await actions.turnOnRecordingAction({ ...scope, feature: "replay" });
        expect(analyticsService.setTrackerEnabled).not.toHaveBeenCalled();
    });

    it("reports whether the site is collecting, for the screen to say why nothing arrives", async () => {
        state.collecting = false;
        expect(await actions.getRecordingStateAction(scope)).toMatchObject({ state: { collecting: false } });
        state.collecting = true;
        expect(await actions.getRecordingStateAction(scope)).toMatchObject({ state: { collecting: true } });
    });

    it("writes and records nothing when the feature is on already", async () => {
        state.stored = JSON.stringify({ replay: true });
        expect(await actions.turnOnRecordingAction({ ...scope, feature: "replay" })).toEqual({});
        expect(db.update).not.toHaveBeenCalled();
        expect(audit.recordAudit).not.toHaveBeenCalled();
    });

    it("refuses somebody who can only view the site", async () => {
        state.level = "view";
        expect(await actions.turnOnRecordingAction({ ...scope, feature: "heatmaps" })).toEqual({
            error: "errors.notYoursToChange"
        });
        expect(db.update).not.toHaveBeenCalled();
        expect(audit.recordAudit).not.toHaveBeenCalled();
    });

    it("refuses somebody the site is not shared with", async () => {
        state.level = null;
        expect(await actions.turnOnRecordingAction({ ...scope, feature: "replay" })).toEqual({
            error: "errors.notYoursToSee"
        });
        expect(db.update).not.toHaveBeenCalled();
    });

    it("refuses a feature it does not know, even from an editor", async () => {
        expect(await actions.turnOnRecordingAction({ ...scope, feature: "doNotTrack" })).toEqual({
            error: "errors.settings"
        });
        expect(db.update).not.toHaveBeenCalled();
        expect(audit.recordAudit).not.toHaveBeenCalled();
    });
});

describe("turning collecting on from the same screens", () => {
    it("starts accepting the script's beats and records it once", async () => {
        state.collecting = false;
        expect(await actions.turnOnCollectingAction(scope)).toEqual({});
        expect(analyticsService.setTrackerEnabled).toHaveBeenCalledWith(SITE, true);
        expect(audit.recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "analytics.tracker.enable", targetId: SITE }));
    });

    it("does nothing when it is on already", async () => {
        expect(await actions.turnOnCollectingAction(scope)).toEqual({});
        expect(analyticsService.setTrackerEnabled).not.toHaveBeenCalled();
    });

    it("refuses somebody who can only view the site", async () => {
        state.level = "view";
        state.collecting = false;
        expect(await actions.turnOnCollectingAction(scope)).toEqual({ error: "errors.notYoursToChange" });
        expect(analyticsService.setTrackerEnabled).not.toHaveBeenCalled();
    });
});
