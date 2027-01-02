/**
 * Every database Polaris runs gets a daily copy by itself, once. What must never
 * happen: touching one that already has copies, or bringing back what its owner took
 * away.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const OWNER = "0192f0aa-0000-7000-8000-00000000b001";

const state = vi.hoisted(() => ({
    found: [] as { id: string; name: string }[],
    protectedAlready: [] as string[],
    nas: [] as {
        connectionId: string;
        name: string;
        kind: string;
        status: string;
        destinationId: null;
    }[],
    plans: [] as { id: string; name: string }[],
    settings: new Map<string, string>(),
    asked: vi.fn(),
    offered: vi.fn(async () => ({ count: 0 })),
    protectResource: vi.fn(async () => ({ id: "resource" })),
    savePlan: vi.fn(async () => ({ id: "plan-new" })),
    notify: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        managedDatabase: {
            findMany: async (args: unknown) => {
                state.asked(args);
                return state.found.map((one) => ({
                    ...one,
                    environment: { project: { ownerId: OWNER } }
                }));
            },
            updateMany: state.offered
        },
        protectedResource: {
            findMany: async () =>
                state.protectedAlready.map((id) => ({ selector: `managed-database:${id}` }))
        },
        backupPlan: {
            findFirst: async ({ where }: { where: { id?: string; name?: string } }) =>
                state.plans.find((plan) =>
                    where.id ? plan.id === where.id : plan.name === where.name
                ) ?? null
        },
        backupDestination: { findFirst: async () => ({ id: "here" }) }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => state.settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void state.settings.set(key, value)
}));
vi.mock("@/lib/backups/manage", () => ({
    protectResource: state.protectResource,
    savePlan: state.savePlan
}));
vi.mock("@/lib/backups/service", () => ({ ensureDefaultDestinations: async () => undefined }));
vi.mock("@/lib/backups/own-protection", () => ({
    candidatesOf: async () => state.nas,
    destinationFor: async () => "nas-destination"
}));
vi.mock("@/lib/notifications/dispatch", () => ({ notify: state.notify }));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string) => key
}));

const { DATABASE_PLAN_NAME, protectNewDatabases } = await import(
    "@/lib/backups/database-protection"
);

beforeEach(() => {
    vi.clearAllMocks();
    state.found = [{ id: "db-1", name: "orders" }];
    state.protectedAlready = [];
    state.nas = [];
    state.plans = [];
    state.settings.clear();
});

describe("a database nobody set copies up for", () => {
    it("is copied every day to the connected NAS", async () => {
        state.nas = [
            {
                connectionId: "n",
                name: "Office NAS",
                kind: "smb",
                status: "active",
                destinationId: null
            }
        ];
        expect(await protectNewDatabases()).toEqual({ protected: 1 });
        expect(state.savePlan).toHaveBeenCalledWith(
            OWNER,
            expect.objectContaining({
                every: "daily",
                keepLast: 14,
                destinationIds: ["nas-destination"]
            })
        );
        expect(state.protectResource).toHaveBeenCalledWith(OWNER, {
            target: { kind: "managed-database", databaseId: "db-1" },
            planId: "plan-new"
        });
        expect(state.notify).toHaveBeenCalledTimes(1);
        expect(state.offered).toHaveBeenCalledTimes(1);
    });

    it("keeps fewer, within a budget, on Polaris's own disk when there is no NAS", async () => {
        await protectNewDatabases();
        const [, plan] = state.savePlan.mock.calls[0] as unknown as [
            string,
            { keepLast: number; maxBytes: number }
        ];
        expect(plan.keepLast).toBe(3);
        expect(plan.maxBytes).toBeGreaterThan(0);
    });

    it("joins the plan made before", async () => {
        state.settings.set(`backups.databasePlan.${OWNER}`, "plan-old");
        state.plans = [{ id: "plan-old", name: "renamed since" }];
        await protectNewDatabases();
        expect(state.savePlan).not.toHaveBeenCalled();
        expect(state.protectResource).toHaveBeenCalledWith(
            OWNER,
            expect.objectContaining({ planId: "plan-old" })
        );
    });

    it("is tried again next time when setting it up failed", async () => {
        state.protectResource.mockRejectedValueOnce(new Error("no"));
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await protectNewDatabases()).toEqual({ protected: 0 });
        expect(state.offered).not.toHaveBeenCalled();
        logged.mockRestore();
    });
});

describe("what its owner decided", () => {
    it("leaves alone a database that already has copies, and does not ask again", async () => {
        state.protectedAlready = ["db-1"];
        expect(await protectNewDatabases()).toEqual({ protected: 0 });
        expect(state.protectResource).not.toHaveBeenCalled();
        expect(state.notify).not.toHaveBeenCalled();
        expect(state.offered).toHaveBeenCalledTimes(1);
    });

    it("does not bring back a plan that was deleted", async () => {
        state.settings.set(`backups.databasePlan.${OWNER}`, "plan-deleted");
        state.plans = [{ id: "another", name: DATABASE_PLAN_NAME }];
        expect(await protectNewDatabases()).toEqual({ protected: 0 });
        expect(state.savePlan).not.toHaveBeenCalled();
    });

    it("looks only at databases it never offered one to, and not at caches or previews", async () => {
        await protectNewDatabases();
        expect(state.asked.mock.calls[0]![0]).toMatchObject({
            where: {
                copiesOfferedAt: null,
                binnedAt: null,
                provider: "",
                mode: { not: "cache" },
                environment: { pullRequest: null }
            }
        });
    });
});
