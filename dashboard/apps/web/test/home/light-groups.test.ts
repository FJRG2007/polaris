/**
 * A group of lights is controlled as one - on and off, brightness, color
 * temperature, color - where every light of it can, and each light is still
 * its own.
 *
 * The rules are the pure ones in `light-group-kinds`; the service is run with
 * the device layer stood in for, asserting which lights were sent what and what
 * was left out, by name.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceView } from "@polaris-app/places/src/lib/device-kinds";
import type { LightSettings } from "@polaris-app/places/src/lib/light-kinds";

const operated: { id: string; action: string; setting: unknown; options: unknown }[] = [];
let refuse = new Set<string>();
let views: DeviceView[] = [];

vi.mock("@polaris/db", () => ({
    Prisma: { PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        placeLabel: {
            findMany: async () => [
                {
                    id: "g1",
                    placeId: "p1",
                    name: "Living room",
                    keepInSync: true,
                    devices: views.map((view) => ({ deviceId: view.id }))
                }
            ],
            findFirst: async () => ({
                id: "g1",
                placeId: "p1",
                name: "Living room",
                keepInSync: true,
                devices: views.map((view) => ({ deviceId: view.id }))
            })
        }
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        // Nobody here is under an access limit.
        resourceScopes: { scopeFor: async () => null },
        auditService: { recordAudit: async () => undefined },
        accessGrants: {}
    }
}));
vi.mock("@polaris-app/places/src/lib/devices", () => ({
    getDevices: async (_install: string, ids: string[]) =>
        views.filter((view) => ids.includes(view.id))
}));
vi.mock("@polaris-app/places/src/lib/sharing", () => ({
    placesReach: async () => ({ everything: true, devices: new Map() }),
    onlyReachable: (things: unknown[]) => things
}));
vi.mock("@polaris-app/places/src/lib/device-operation", () => ({
    operateDevice: async (
        _user: unknown,
        _install: string,
        id: string,
        action: string,
        setting: unknown,
        _where: unknown,
        options: unknown
    ) => {
        if (refuse.has(id)) throw new Error("It would not answer");
        operated.push({ id, action, setting, options });
        return views.find((view) => view.id === id)!;
    }
}));

import { controlLightGroup } from "@polaris-app/places/src/lib/light-groups";
import { readGroup, planGroupCommand } from "@polaris-app/places/src/lib/light-group-kinds";

const FULL: LightSettings = {
    brightness: { level: 50 },
    temperature: { kelvin: 3000, min: 2200, max: 6500 },
    color: { hue: 30, saturation: 80 }
};

function light(id: string, over: Partial<DeviceView> = {}): DeviceView {
    return {
        id,
        vendor: "hue",
        kind: "light",
        name: `Lamp ${id}`,
        zone: "",
        placeId: "p1",
        roomId: null,
        labelIds: ["g1"],
        model: "",
        firmware: "",
        state: "on",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        batteryLowPercent: null,
        online: true,
        controllable: true,
        reading: null,
        stateAt: null,
        climate: null,
        air: null,
        light: FULL,
        appliance: null,
        litter: null,
        switchSettings: null,
        profile: null,
        reach: null,
        accountId: "acct",
        gone: null,
        readingsOff: [],
        ...over
    } as DeviceView;
}

beforeEach(() => {
    operated.length = 0;
    refuse = new Set();
    views = [light("a"), light("b"), light("c")];
});

describe("what a group reads as", () => {
    it("is lit, dark or mixed, counting only lights that answer", () => {
        expect(readGroup([light("a"), light("b")]).state).toBe("on");
        expect(readGroup([light("a", { state: "off" }), light("b", { state: "off" })]).state).toBe(
            "off"
        );
        expect(readGroup([light("a"), light("b", { state: "off" })]).state).toBe("mixed");
        // A bulb that is unplugged does not make a lit room read as mixed.
        expect(readGroup([light("a"), light("b", { online: false, state: "off" })]).state).toBe("on");
    });

    it("offers a setting only when every light has it", () => {
        const plain = light("b", {
            light: { brightness: { level: 10 }, temperature: null, color: null }
        });
        const read = readGroup([light("a"), plain]);
        expect(read.light?.brightness).not.toBeNull();
        expect(read.light?.temperature).toBeNull();
        expect(read.light?.color).toBeNull();
    });

    it("narrows the color temperature to the range every light accepts", () => {
        const warm = light("b", {
            light: { ...FULL, temperature: { kelvin: 2700, min: 2700, max: 5000 } }
        });
        expect(readGroup([light("a"), warm]).light?.temperature).toEqual({
            kelvin: null,
            min: 2700,
            max: 5000
        });
    });

    it("has nothing to offer when a light has not said what it can do", () => {
        expect(readGroup([light("a"), light("b", { light: null })]).light).toBeNull();
    });
});

describe("what a group command goes to", () => {
    it("names the lights it leaves out and why", () => {
        const plan = planGroupCommand(
            [
                light("a"),
                light("b", { online: false }),
                light("c", { controllable: false }),
                light("d", { light: { brightness: null, temperature: null, color: null } })
            ],
            "set-brightness",
            { action: "set-brightness", level: 40 }
        );
        expect(plan.targets.map((each) => each.id)).toEqual(["a"]);
        expect(plan.skipped.map((each) => each.id).sort()).toEqual(["b", "c", "d"]);
    });

    it("skips a light whose range does not take the temperature", () => {
        const plan = planGroupCommand(
            [light("a"), light("b", { light: { ...FULL, temperature: { kelvin: 3000, min: 2700, max: 4000 } } })],
            "set-color-temp",
            { action: "set-color-temp", kelvin: 6000 }
        );
        expect(plan.targets.map((each) => each.id)).toEqual(["a"]);
    });
});

describe("controlling a group", () => {
    const user = { id: "u", name: "Ana" } as never;

    it("sends one command to every light, each through its own operate", async () => {
        const result = await controlLightGroup(user, "i", { id: "g1" }, "turn-off");
        expect(operated.map((each) => each.id).sort()).toEqual(["a", "b", "c"]);
        expect(operated.every((each) => each.action === "turn-off")).toBe(true);
        expect(result.done).toHaveLength(3);
    });

    it("carries a brightness to every light", async () => {
        await controlLightGroup(user, "i", { id: "g1" }, "set-brightness", {
            action: "set-brightness",
            level: 30
        });
        expect(operated.map((each) => each.setting)).toEqual(
            Array(3).fill({ action: "set-brightness", level: 30 })
        );
    });

    it("lets the rest go when one light will not answer, and names it", async () => {
        refuse = new Set(["b"]);
        const result = await controlLightGroup(user, "i", { id: "g1" }, "turn-on");
        expect(result.done.map((each) => each.id).sort()).toEqual(["a", "c"]);
        expect(result.failed.map((each) => each.name)).toEqual(["Lamp b"]);
    });

    it("refuses, in a sentence, when not one light could do it", async () => {
        views = [light("a", { online: false })];
        await expect(controlLightGroup(user, "i", { id: "g1" }, "turn-on")).rejects.toThrow(
            "None of the lights could do that"
        );
    });

    it("does not also mirror a group that keeps itself in sync", async () => {
        await controlLightGroup(user, "i", { id: "g1" }, "turn-on");
        expect(operated.every((each) => (each.options as { mirror: boolean }).mirror === false)).toBe(
            true
        );
    });

    it("leaves each light individually controllable: a group is only labels", async () => {
        await controlLightGroup(user, "i", { id: "g1" }, "turn-off");
        // Nothing about the group's own state is stored on a light.
        expect(views.every((view) => view.labelIds.includes("g1"))).toBe(true);
    });
});
