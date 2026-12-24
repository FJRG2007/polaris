/**
 * `ensureOwnProtection` wires the facts (`default-protection.ts`'s job) to
 * actually creating Polaris's own daily plan to a connected NAS, with no setup
 * from the operator. The case that must never happen is touching a plan the
 * operator made or already offsite.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = "0192f0aa-0000-7000-8000-00000000a001";

const state = vi.hoisted(() => ({
    connections: [] as { id: string; name: string; kind: string; status: string }[],
    destinations: [] as { id: string; connectionId: string }[],
    resource: null as {
        planId: string | null;
        plan: { destinations: { destination: { kind: string } }[] } | null;
    } | null,
    namedPlanCount: 0,
    settings: new Map<string, string>(),
    createDestination: vi.fn(async () => ({ id: "destination-new" })),
    protectResource: vi.fn(async () => ({ id: "resource-new" })),
    savePlan: vi.fn(async () => ({ id: "plan-new" })),
    setResourcePlan: vi.fn(async () => undefined),
    ensureDefaultDestinations: vi.fn(async () => undefined),
    notifyOperators: vi.fn(async () => undefined)
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findMany: vi.fn(async () => [{ id: ADMIN }])
        },
        storageConnection: {
            findMany: vi.fn(async () => state.connections)
        },
        backupDestination: {
            findMany: vi.fn(async () => state.destinations),
            findFirst: vi.fn(async () => null)
        },
        protectedResource: {
            findUnique: vi.fn(async () => state.resource)
        },
        backupPlan: {
            count: vi.fn(async () => state.namedPlanCount)
        }
    },
    VISIBLE_USER: { bannedAt: null, disabledAt: null }
}));

vi.mock("@/lib/setting-store", () => ({
    getSetting: vi.fn(async (key: string) => state.settings.get(key) ?? null),
    setSetting: vi.fn(async (key: string, value: string | null) => {
        if (value === null) state.settings.delete(key);
        else state.settings.set(key, value);
    })
}));

vi.mock("@/lib/backups/manage", () => ({
    createDestination: state.createDestination,
    protectResource: state.protectResource,
    savePlan: state.savePlan,
    setResourcePlan: state.setResourcePlan
}));

vi.mock("@/lib/backups/service", () => ({
    ensureDefaultDestinations: state.ensureDefaultDestinations,
    runBackup: vi.fn(async () => ({ status: "ok" }))
}));

vi.mock("@/lib/notifications/operators", () => ({
    notifyOperators: state.notifyOperators
}));

const { ensureOwnProtection } = await import("@/lib/backups/own-protection");
const { OWN_PLAN_NAME } = await import("@/lib/backups/default-protection");

const nas = (over: Partial<(typeof state)["connections"][number]> = {}) => ({
    id: "nas-1",
    name: "Office NAS",
    kind: "smb",
    status: "active",
    ...over
});

beforeEach(() => {
    state.connections = [];
    state.destinations = [];
    state.resource = null;
    state.namedPlanCount = 0;
    state.settings.clear();
    vi.clearAllMocks();
});

describe("ensureOwnProtection", () => {
    it("silently creates a destination and a daily plan the first time a NAS is connected", async () => {
        state.connections = [nas()];

        const result = await ensureOwnProtection();

        expect(result).toMatchObject({ action: "create", ownerId: ADMIN });
        expect(state.ensureDefaultDestinations).toHaveBeenCalledWith(ADMIN);
        expect(state.createDestination).toHaveBeenCalledWith(
            ADMIN,
            expect.objectContaining({
                kind: "connection",
                connectionId: "nas-1",
                basePath: "polaris-backups"
            })
        );
        expect(state.protectResource).toHaveBeenCalledWith(ADMIN, {
            target: { kind: "polaris-database" }
        });
        expect(state.savePlan).toHaveBeenCalledWith(
            ADMIN,
            expect.objectContaining({
                name: OWN_PLAN_NAME,
                every: "daily",
                destinationIds: ["destination-new"]
            })
        );
        expect(state.setResourcePlan).toHaveBeenCalledWith(ADMIN, "resource-new", "plan-new");
        expect(state.settings.get(`backups.ownPlan.${ADMIN}`)).toBe("plan-new");
        expect(state.notifyOperators).toHaveBeenCalledTimes(1);
        expect(state.notifyOperators.mock.calls[0]?.[0]).toMatchObject({
            event: "backups.protected"
        });
    });

    it("never touches a plan that already copies the database off this machine", async () => {
        state.connections = [nas()];
        state.resource = {
            planId: "their-plan",
            plan: { destinations: [{ destination: { kind: "connection" } }] }
        };

        const result = await ensureOwnProtection();

        expect(result).toMatchObject({ action: "none", reason: "offsite", ownerId: ADMIN });
        expect(state.createDestination).not.toHaveBeenCalled();
        expect(state.savePlan).not.toHaveBeenCalled();
        expect(state.setResourcePlan).not.toHaveBeenCalled();
        expect(state.notifyOperators).not.toHaveBeenCalled();
    });

    it("only proposes, and only once, when the operator kept their own plan local", async () => {
        state.connections = [nas()];
        state.resource = {
            planId: "their-plan",
            plan: { destinations: [{ destination: { kind: "local" } }] }
        };

        const first = await ensureOwnProtection();
        expect(first).toMatchObject({ action: "propose", ownerId: ADMIN });
        expect(state.savePlan).not.toHaveBeenCalled();
        expect(state.setResourcePlan).not.toHaveBeenCalled();
        expect(state.notifyOperators).toHaveBeenCalledTimes(1);

        const second = await ensureOwnProtection();
        expect(second).toMatchObject({ action: "propose", ownerId: ADMIN });
        // Said once: the operator's own plan is never nagged about again.
        expect(state.notifyOperators).toHaveBeenCalledTimes(1);
    });

    it("does nothing without a NAS connected", async () => {
        const result = await ensureOwnProtection();

        expect(result).toEqual({ action: "none", reason: "no-nas" });
        expect(state.createDestination).not.toHaveBeenCalled();
        expect(state.notifyOperators).not.toHaveBeenCalled();
    });

    it("never brings back its own plan after the operator removed it", async () => {
        state.connections = [nas()];
        state.settings.set(`backups.ownPlan.${ADMIN}`, "plan-that-was-deleted");

        const result = await ensureOwnProtection();

        expect(result).toMatchObject({ action: "none", reason: "removed", ownerId: ADMIN });
        expect(state.createDestination).not.toHaveBeenCalled();
        expect(state.savePlan).not.toHaveBeenCalled();
        expect(state.notifyOperators).not.toHaveBeenCalled();
    });

    it("reuses an existing destination to the same NAS instead of creating a second one", async () => {
        state.connections = [nas()];
        state.destinations = [{ id: "destination-existing", connectionId: "nas-1" }];

        await ensureOwnProtection();

        expect(state.createDestination).not.toHaveBeenCalled();
        expect(state.savePlan).toHaveBeenCalledWith(
            ADMIN,
            expect.objectContaining({ destinationIds: ["destination-existing"] })
        );
    });
});
