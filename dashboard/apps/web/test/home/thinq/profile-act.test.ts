/**
 * A press on an LG appliance through the service every screen and automation
 * uses (`actOnDevice`): a setting the profile accepts reaches the driver and
 * lands on the stored profile at once; one it does not is refused before
 * anything is sent; equipment with no power switch cannot be switched.
 */

import * as fixtures from "./fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readThinqProfile } from "@polaris-app/places/src/lib/integrations/thinq-profile";

const act = vi.fn();
const updates: { where: { id: string }; data: Record<string, unknown> }[] = [];
let kind = "machine";

const PROFILE = readThinqProfile(
    "DEVICE_AIR_CONDITIONER",
    fixtures.AIR_CONDITIONER_PROFILE,
    fixtures.AIR_CONDITIONER_STATE
);

function row(id: string) {
    return {
        id,
        externalId: fixtures.AIR_CONDITIONER.deviceId,
        accountId: "account-1",
        vendor: "lg",
        kind,
        name: "Fixture air conditioner",
        zone: null,
        placeId: null,
        model: null,
        firmware: null,
        state: "on",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        controllable: true,
        value: null,
        unit: null,
        climate: null,
        air: null,
        light: null,
        appliance: null,
        litter: null,
        switchSettings: null,
        profile: PROFILE,
        reach: null,
        stateAt: null
    };
}

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        placeDevice: {
            findFirst: async () => row("device-1"),
            findMany: async () => [],
            update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
                updates.push(args);
                return { ...row(args.where.id), ...args.data };
            }
        },
        placeDeviceEvent: { create: vi.fn() }
    }
}));

vi.mock("@polaris-app/places/src/lib/device-accounts", () => ({
    accountWithCredentials: async () => ({ view: { connection: "lg-thinq" }, credentials: {} }),
    driverFor: () => ({ act }),
    accountFailed: vi.fn()
}));
vi.mock("@polaris-app/places/src/lib/device-live", () => ({ announceDevices: vi.fn() }));
vi.mock("@polaris-app/places/src/lib/automation-runtime", () => ({ observePresses: vi.fn(), observeDevices: vi.fn() }));
vi.mock("@polaris-app/places/src/lib/device-watch", () => ({ requestFollowUps: vi.fn() }));

const { actOnDevice } = await import("@polaris-app/places/src/lib/devices");

beforeEach(() => {
    act.mockReset();
    updates.length = 0;
    kind = "machine";
});

describe("a profiled appliance through actOnDevice", () => {
    it("sends a setting the profile accepts and shows it at once", async () => {
        const command = {
            action: "set-option" as const,
            setting: "profile" as const,
            property: "airFlow.windStrength",
            value: "HIGH"
        };
        const view = await actOnDevice("app", "device-1", "set-option", "", command);
        expect(act).toHaveBeenCalledWith(
            {},
            { externalId: fixtures.AIR_CONDITIONER.deviceId, kind: "machine" },
            "set-option",
            command
        );
        const fan = view.profile?.properties.find((p) => p.id === "airFlow.windStrength");
        expect(fan?.value).toBe("HIGH");
    });

    it("refuses a value the profile does not offer before anything is sent", async () => {
        await expect(
            actOnDevice("app", "device-1", "set-option", "", {
                action: "set-option",
                setting: "profile",
                property: "airFlow.windStrength",
                value: "TURBO"
            })
        ).rejects.toThrow("That value is not one this device accepts");
        expect(act).not.toHaveBeenCalled();
    });

    it("switches a machine, and refuses to switch equipment", async () => {
        const view = await actOnDevice("app", "device-1", "turn-off");
        expect(act).toHaveBeenCalledTimes(1);
        expect(view.state).toBe("off");
        kind = "equipment";
        await expect(actOnDevice("app", "device-1", "turn-on")).rejects.toThrow(/cannot be told/);
        expect(act).toHaveBeenCalledTimes(1);
    });
});
