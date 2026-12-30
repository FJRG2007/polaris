/**
 * The minute tick hears the central engine's automations: once the last one has
 * moved off Places, its clock and held triggers are still evaluated.
 */

import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ fired: [] as string[], synced: 0 }));

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: { placeAutomationRun: { count: async () => 0 } }
}));
vi.mock("@polaris-app/places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "install-1" })
}));
vi.mock("@polaris-app/places/src/lib/automation-move", () => ({
    movePlaceAutomations: async () => 0
}));
vi.mock("@polaris-app/places/src/lib/scene-tv", () => ({ watchSceneTvs: async () => {} }));
vi.mock("@polaris-app/places/src/lib/devices", () => ({
    syncDevices: async () => {
        state.synced += 1;
    }
}));
vi.mock("@polaris-app/places/src/lib/automation-store", () => ({
    prismaAutomationStore: {
        enabledAutomations: async () => [],
        claimDueRuns: async () => []
    }
}));
vi.mock("@polaris-app/places/src/lib/automation-central", () => ({
    centralRecords: async () => [
        {
            id: "central:x",
            installedAppId: "install-1",
            placeId: "place-1",
            ownerId: "owner",
            name: "Fixture",
            enabled: true,
            armedAt: new Date(0),
            definition: {
                timeZone: "UTC",
                triggers: [{ id: "every", kind: "interval", minutes: 1 }],
                conditions: { match: "all", groups: [] },
                actions: []
            },
            central: { automationId: "x", legacyId: null }
        }
    ],
    fireCentral: async (_record: unknown, key: string) => {
        state.fired.push(key);
        return true;
    }
}));

const { tickAutomations } = await import("@polaris-app/places/src/lib/automation-runtime");

describe("the tick with nothing left on the Places engine", () => {
    it("reads the devices and fires the central automation's clock trigger", async () => {
        await tickAutomations();
        expect(state.synced).toBe(1);
        expect(state.fired).toHaveLength(1);
        expect(state.fired[0]).toMatch(/^interval:every:/);
    });
});
