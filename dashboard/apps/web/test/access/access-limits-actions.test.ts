/**
 * Writing and reading a limit from the admin screens: only for a principal that
 * exists, only in a shape the app knows, and named again when it is read back.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = "0192f0aa-0000-7000-8000-000000000001";
const GROUP = "0192f0aa-0000-7000-8000-000000000002";
const APP = "0192f0aa-0000-7000-8000-000000000003";

const state = vi.hoisted(() => ({ admin: true, exists: true }));
const auth = vi.hoisted(() => ({
    setScope: vi.fn(async () => undefined),
    quotasOn: vi.fn(async () => new Map()),
    setQuota: vi.fn(async () => undefined),
    scopesOn: vi.fn(async () => new Map())
}));
const recordAudit = vi.hoisted(() => vi.fn());

vi.mock("@polaris/auth", () => auth);
vi.mock("@/lib/limits/usage", () => ({ limitUsage: async () => new Map() }));
vi.mock("@/lib/limits/catalog", () => ({ restrictionCatalog: async () => [] }));
vi.mock("@polaris/db", () => {
    const table = { findUnique: async () => (state.exists ? { id: "x" } : null) };
    return {
        prisma: {
            user: table,
            group: table,
            policy: table,
            application: { findMany: async () => [{ id: APP, name: "shop", environment: null }] },
            analyticsSite: { findMany: async () => [] }
        }
    };
});
vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (!state.admin) throw new Error("denied");
        return { id: ADMIN };
    }
}));
vi.mock("@/lib/audit-service", () => ({ recordAudit }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

const actions = await import("@/app/(app)/admin/access-limits/actions");
const principal = { type: "group" as const, id: GROUP };
const entries = [{ id: `application:${APP}`, features: ["view", "export"] }];
const failed = { error: "accessLimits.failed" };

beforeEach(() => {
    vi.clearAllMocks();
    state.admin = true;
    state.exists = true;
});

describe("saving a limit", () => {
    it("writes and lifts it, leaving an audit entry each time", async () => {
        expect(await actions.saveLimitAction({ principal, app: "analytics", entries })).toEqual({});
        expect(auth.setScope).toHaveBeenLastCalledWith({
            principalType: "group",
            principalId: GROUP,
            app: "analytics",
            entries,
            updatedById: ADMIN
        });
        expect(
            await actions.saveLimitAction({ principal, app: "analytics", entries: null })
        ).toEqual({});
        expect(auth.setScope).toHaveBeenLastCalledWith(expect.objectContaining({ entries: null }));
        expect(recordAudit.mock.calls.map(([entry]) => entry.action)).toEqual([
            "access.limit.set",
            "access.limit.lift"
        ]);
    });

    it("writes nothing for an unknown app, a principal that is gone, or somebody who is not an administrator", async () => {
        expect(await actions.saveLimitAction({ principal, app: "nope", entries })).toEqual(failed);
        state.exists = false;
        expect(await actions.saveLimitAction({ principal, app: "analytics", entries })).toEqual(
            failed
        );
        state.admin = false;
        await expect(
            actions.saveLimitAction({ principal, app: "analytics", entries })
        ).rejects.toThrow("denied");
        await expect(actions.loadLimitsAction(principal)).rejects.toThrow("denied");
        expect(auth.setScope).not.toHaveBeenCalled();
    });
});

describe("reading limits", () => {
    it("names each resource, and marks one that no longer exists", async () => {
        auth.scopesOn.mockResolvedValueOnce(
            new Map([["analytics", [...entries, { id: "application:gone", features: ["view"] }]]])
        );
        expect(await actions.loadLimitsAction(principal)).toEqual({
            limits: [
                {
                    app: "analytics",
                    entries: [
                        { ...entries[0], label: "shop" },
                        { id: "application:gone", features: ["view"], label: null }
                    ]
                },
                { app: "notes", entries: null },
                { app: "deploy", entries: null },
                { app: "places", entries: null }
            ],
            quotas: []
        });
    });

    it("tells no limit apart from a limit to nothing", async () => {
        expect(await actions.loadLimitsAction(principal)).toEqual({
            limits: [
                { app: "analytics", entries: null },
                { app: "notes", entries: null },
                { app: "deploy", entries: null },
                { app: "places", entries: null }
            ],
            quotas: []
        });
        auth.scopesOn.mockResolvedValueOnce(new Map([["analytics", []]]));
        expect(await actions.loadLimitsAction(principal)).toEqual({
            limits: [
                { app: "analytics", entries: [] },
                { app: "notes", entries: null },
                { app: "deploy", entries: null },
                { app: "places", entries: null }
            ],
            quotas: []
        });
    });
});
