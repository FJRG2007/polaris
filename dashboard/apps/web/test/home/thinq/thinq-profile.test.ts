/**
 * An LG ThinQ capability profile, read into the controls Places draws: every
 * type becomes the right control, compartments and parts keep their place, and
 * a change is written back in the shape LG's control request takes.
 */

import { describe, expect, it } from "vitest";
import * as kinds from "@polaris-app/places/src/lib/device-kinds";
import {
    readThinqProfile,
    thinqControlBody
} from "@polaris-app/places/src/lib/integrations/thinq-profile";
import * as fixtures from "./fixtures";

function byId(view: kinds.ProfileView, id: string): kinds.ProfileProperty {
    const property = kinds.profileProperty(view, id);
    if (!property) throw new Error(`no property ${id}`);
    return property;
}

describe("readThinqProfile", () => {
    const ac = readThinqProfile(
        "DEVICE_AIR_CONDITIONER",
        fixtures.AIR_CONDITIONER_PROFILE,
        fixtures.AIR_CONDITIONER_STATE
    );

    it("reads every known type with its value, and leaves unknown types out", () => {
        expect(byId(ac, "airFlow.windStrength")).toMatchObject({
            type: "enum",
            readable: true,
            writable: true,
            choices: ["LOW", "MID", "HIGH", "AUTO"],
            value: "MID"
        });
        expect(byId(ac, "temperature.targetTemperature")).toMatchObject({
            type: "range",
            range: { min: 18, max: 30, step: 1 },
            unit: "C",
            value: 19
        });
        expect(byId(ac, "powerSave.powerSaveEnabled")).toMatchObject({
            type: "boolean",
            value: false
        });
        expect(byId(ac, "temperature.currentTemperature")).toMatchObject({
            writable: false,
            value: 25
        });
        expect(kinds.profileProperty(ac, "customList.entries")).toBeNull();
    });

    it("finds the power switch, and reads on from it", () => {
        expect(ac.power).toBe("operation.airConOperationMode");
        expect(kinds.profileState(ac, true)).toBe("on");
        expect(kinds.profileState(ac, false)).toBe("unknown");
    });

    it("draws the power as the switch and everything else settable as a control", () => {
        const controls = kinds.profileControls(ac).map((property) => property.id);
        expect(controls).not.toContain("operation.airConOperationMode");
        expect(controls).toEqual(
            expect.arrayContaining([
                "airConJobMode.currentJobMode",
                "airFlow.windStrength",
                "operation.airCleanOperationMode",
                "powerSave.powerSaveEnabled",
                "temperature.targetTemperature"
            ])
        );
        const readings = kinds.profileReadings(ac).map((property) => property.id);
        expect(readings).toEqual(["temperature.currentTemperature", "filterInfo.usedTime"]);
    });

    it("reads a washer listed per drum, its stage as the badge and its power from the stage", () => {
        const washer = readThinqProfile(
            "DEVICE_WASHER",
            fixtures.WASHER_PROFILE,
            fixtures.WASHER_STATE
        );
        expect(washer.power).toBe("MAIN@operation.washerOperationMode");
        expect(washer.headline).toBe("MAIN@runState.currentState");
        expect(byId(washer, "MAIN@runState.currentState").value).toBe("RINSING");
        expect(byId(washer, "MAIN@detergent.detergentSetting")).toMatchObject({
            type: "string",
            writable: false,
            value: "NORMAL"
        });
        // Write-only power: the state comes from the stage, which is not off.
        expect(kinds.profileState(washer, true)).toBe("on");
        expect(kinds.profileBadge(washer)).toBe("Rinsing");
        // A drum's property is set with the drum named beside the resource.
        expect(
            thinqControlBody(byId(washer, "MAIN@operation.washerOperationMode"), "START")
        ).toEqual({
            location: { locationName: "MAIN" },
            operation: { washerOperationMode: "START" }
        });
    });

    it("sets each drum of a two-drum washer at its own location", () => {
        const [main] = fixtures.WASHER_PROFILE.property;
        const profile = {
            property: [main, { ...main, location: { locationName: "MINI" } }]
        };
        const state = [
            ...fixtures.WASHER_STATE,
            {
                ...fixtures.WASHER_STATE[0],
                location: { locationName: "MINI" },
                runState: { currentState: "END" }
            }
        ];
        const washer = readThinqProfile("DEVICE_WASHER", profile, state);
        expect(byId(washer, "MAIN@runState.currentState").value).toBe("RINSING");
        expect(byId(washer, "MINI@runState.currentState").value).toBe("END");
        expect(
            thinqControlBody(byId(washer, "MINI@operation.washerOperationMode"), "STOP")
        ).toEqual({
            location: { locationName: "MINI" },
            operation: { washerOperationMode: "STOP" }
        });
        expect(thinqControlBody(byId(washer, "MAIN@timer.relativeHourToStart"), 3)).toEqual({
            location: { locationName: "MAIN" },
            timer: { relativeHourToStart: 3 }
        });
    });

    it("reads compartments, and sets one with its location beside the value", () => {
        const fridge = readThinqProfile(
            "DEVICE_REFRIGERATOR",
            fixtures.FRIDGE_PROFILE,
            fixtures.FRIDGE_STATE
        );
        expect(fridge.power).toBeNull();
        const freezer = byId(fridge, "FREEZER@temperature.targetTemperature");
        expect(freezer).toMatchObject({ value: -18, unit: "C", located: true });
        expect(thinqControlBody(freezer, -20)).toEqual({
            temperature: { locationName: "FREEZER", targetTemperature: -20 }
        });
        expect(kinds.propertyLabel(freezer)).toBe("Freezer - Target temperature");
    });

    it("reads a combined unit part by part, and wraps a change in its part", () => {
        const tower = readThinqProfile(
            "DEVICE_WASHTOWER",
            fixtures.WASHTOWER_PROFILE,
            fixtures.WASHTOWER_STATE
        );
        expect(byId(tower, "washer/runState.currentState").value).toBe("RUNNING");
        expect(byId(tower, "dryer/runState.currentState").value).toBe("POWER_OFF");
        expect(
            thinqControlBody(byId(tower, "washer/operation.washerOperationMode"), "STOP")
        ).toEqual({ washer: { operation: { washerOperationMode: "STOP" } } });
    });

    it("survives a profile that is not one", () => {
        expect(readThinqProfile("DEVICE_X", null, null).properties).toEqual([]);
        expect(readThinqProfile("DEVICE_X", { property: "nonsense" }, 42).properties).toEqual([]);
    });
});

describe("profile commands", () => {
    const ac = readThinqProfile(
        "DEVICE_AIR_CONDITIONER",
        fixtures.AIR_CONDITIONER_PROFILE,
        fixtures.AIR_CONDITIONER_STATE
    );
    const command = (property: string, value: kinds.ProfileValue): kinds.ProfileCommand => ({
        action: "set-option",
        setting: "profile",
        property,
        value
    });

    it("accepts what the profile offers and refuses everything else", () => {
        const target = { kind: "machine", climate: null, air: null, profile: ac };
        expect(kinds.commandIssue(target, command("airFlow.windStrength", "HIGH"))).toBeNull();
        expect(kinds.commandIssue(target, command("airFlow.windStrength", "TURBO"))).toBe(
            "That value is not one this device accepts"
        );
        expect(kinds.commandIssue(target, command("temperature.targetTemperature", 31))).toBe(
            "That value is not one this device accepts"
        );
        expect(kinds.commandIssue(target, command("temperature.currentTemperature", 20))).toBe(
            "That setting is not one this device has"
        );
        expect(
            kinds.commandIssue({ ...target, profile: null }, command("airFlow.windStrength", "LOW"))
        ).toBe("That device has not said what it can be set to yet");
    });

    it("applies a change to what is shown", () => {
        const applied = kinds.applyCommand(
            { kind: "machine", climate: null, air: null, profile: ac },
            command("temperature.targetTemperature", 22)
        );
        expect(
            applied &&
                "profile" in applied &&
                byId(applied.profile, "temperature.targetTemperature").value
        ).toBe(22);
    });
});

describe("profile words", () => {
    it("uses the catalog's word, and spells out a code it does not have", () => {
        expect(kinds.profileWord("POWER_ON")).toBe("On");
        expect(kinds.profileWord("windStrength")).toBe("Fan speed");
        expect(kinds.profileWord("someNewProperty")).toBe("Some new property");
        expect(kinds.profileWord("EXTRA_RINSE_PLUS")).toBe("Extra rinse plus");
        expect(kinds.profileWord("PM10")).toBe("PM10");
        expect(kinds.profileWord("DEVICE_STICK_CLEANER")).toBe("Stick cleaner");
    });
});
