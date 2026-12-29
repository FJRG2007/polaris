/**
 * Every numeric level of a device, as a knob and a +/- key work it.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const { deviceLevels, levelChoices, levelRow, onGrid, pushChoices } = await import(
    "@polaris-app/places/src/lib/deck-levels"
);
const { placesDeckActions } = await import("@polaris-app/places/src/lib/deck-actions");

const ID = "22222222-2222-4222-8222-222222222222";
const row = (more: Record<string, unknown>) =>
    levelRow.parse({ id: ID, name: "Thing", online: true, state: "on", actions: [], ...more });
const action = (id: string) => placesDeckActions().find((entry) => entry.id === id)!;
const level = (device: ReturnType<typeof row>, key: string) =>
    deviceLevels(device, "en-US").find((entry) => entry.key === key)!;

const unit = row({
    kind: "climate",
    actions: ["turn-on", "turn-off", "set-temperature", "set-fan"],
    climate: { target: 22, min: 16, max: 30, step: 0.5, fan: "low", fans: ["auto", "low", "medium", "high"] }
});

describe("onGrid", () => {
    it("lands on the range's own steps, inside it", () => {
        expect(onGrid(22.3, { min: 16, max: 30, step: 0.5 })).toBe(22.5);
        expect(onGrid(99, { min: 16, max: 30, step: 0.5 })).toBe(30);
        expect(onGrid(-1, { min: 16, max: 30, step: 0.5 })).toBe(16);
        expect(onGrid(100, { min: 0, max: 10, step: 3 })).toBe(9);
    });
});

describe("device levels", () => {
    it("moves an air conditioner's temperature by its step and its fan by position", () => {
        expect(level(unit, "temperature").set(22.5)).toEqual({ action: "set-temperature", target: 22.5 });
        expect(level(unit, "temperature").set(22.1)).toBeNull();
        const fan = level(unit, "fan");
        expect([fan.value, fan.min, fan.max]).toEqual([1, 1, 3]);
        expect(fan.set(3)).toEqual({ action: "set-fan", fan: "high" });
        expect(fan.push()).toEqual({ action: "turn-off" });
        expect(fan.push(true)).toEqual({ action: "turn-on" });
    });

    it("sets a speaker's volume and mutes it on a push", () => {
        const speaker = row({
            kind: "speaker",
            volume: { level: 10, max: 40, muted: false },
            levels: [{ property: "volume", key: "volume", value: 10, min: 0, max: 40, step: 1 }]
        });
        expect(level(speaker, "volume").set(12)).toEqual({ action: "set-option", property: "volume", value: 12 });
        expect(level(speaker, "volume").push()).toEqual({ action: "set-option", property: "muted", value: true });
        expect(level(speaker, "volume").push(true)).toEqual({ action: "set-option", property: "muted", value: false });
    });

    it("reaches a TV's volume with its remote's keys", () => {
        const tv = row({ kind: "tv", actions: ["turn-on", "turn-off", "press"], volume: { level: 12, max: 100, muted: false } });
        expect(level(tv, "volume").set(9)).toEqual({ action: "press", key: "volume_down", times: 3 });
        expect(level(tv, "volume").push()).toEqual({ action: "press", key: "mute" });
        expect(level(tv, "volume").push(true)).toBeNull();
    });

    it("offers any range an appliance declares, under a short key when its id is long", () => {
        const id = "FRIDGE@temperatureInUnits.targetTemperature";
        const fridge = row({
            kind: "equipment",
            levels: [{ property: id, key: "targetTemperature", location: "FRIDGE", value: 4, min: 1, max: 7, step: 1, unit: "C" }]
        });
        const [only] = deviceLevels(fridge, "en-US");
        expect(only!.key.startsWith("h:")).toBe(true);
        expect(only!.unit).toBe("°");
        expect(only!.set(5)).toEqual({ action: "set-option", property: id, value: 5 });
        expect(only!.push()).toBeNull();
    });

    it("offers nothing on a device that says it has nothing to set", () => {
        expect(deviceLevels(row({ kind: "switch", actions: ["turn-on", "turn-off"] }), "en-US")).toEqual([]);
    });

    it("lists each device's levels, and one push each", () => {
        const rows = { devices: [unit] };
        expect(levelChoices(rows, "es-ES").map((choice) => choice.label)).toEqual([
            "Thing - Temperatura",
            "Thing - Ventilador"
        ]);
        expect(pushChoices(rows, "en-US")).toEqual([{ value: `${ID}/temperature`, label: "Thing" }]);
    });
});

describe("the level actions", () => {
    const read = { devices: [unit] };
    const target = `${ID}/temperature`;

    it("turns and pushes on the dial", () => {
        const dial = action("places.level");
        expect(dial.run.input({ target, level: 23 }, { read })).toEqual({
            deviceId: ID,
            action: "set-temperature",
            target: 23,
            wait: false
        });
        expect(dial.run.input({ target, level: 0 }, { push: true, read })).toEqual({
            deviceId: ID,
            action: "turn-off",
            wait: false
        });
        expect(dial.read!.pick(read, "en-US", { target })).toEqual({
            tone: "ok",
            on: true,
            value: "22°",
            level: { name: "Thing", value: 22, min: 16, max: 30, step: 0.5, unit: "°", off: false }
        });
    });

    it("steps up and down on a key", () => {
        const step = action("places.level-step");
        expect(step.run.input({ target, change: -2 }, { read })).toEqual({
            deviceId: ID,
            action: "set-temperature",
            target: 21,
            wait: false
        });
        expect(step.options.safeParse({ target: "nonsense" }).success).toBe(false);
    });

    it("names every Places deck action in the app's manifest", () => {
        const manifest = readFileSync(new URL("../../../places/package.json", import.meta.url), "utf8");
        for (const entry of placesDeckActions()) expect(manifest).toContain(`"${entry.id}"`);
    });
});
