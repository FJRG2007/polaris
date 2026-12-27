/**
 * What turning a scene off sends to put a device back as it was. Pure.
 *
 * A scene never opens a door on its way out: a lock that was unlocked before and
 * is locked now stays locked, and is said so.
 */

import * as kinds from "./device-kinds";

/** What is kept of a device at the moment a scene is turned on. */
export type DeviceSnapshot = Pick<
    kinds.DeviceView,
    "id" | "name" | "kind" | "state" | "light" | "climate" | "air" | "switchSettings"
>;

/** Why something could not be put back; each has a sentence on screen. */
export const RESTORE_FAILURES = [
    "offline",
    "gone",
    "notControllable",
    "unknownState",
    "leftLocked",
    "refused"
] as const;
export type RestoreFailure = (typeof RESTORE_FAILURES)[number];

export interface RestoreStep {
    readonly action: kinds.DeviceAction;
    readonly command?: kinds.DeviceCommand;
}

export type RestorePlan = { readonly steps: RestoreStep[] } | { readonly failure: RestoreFailure };

export function snapshotOf(device: kinds.DeviceView): DeviceSnapshot {
    const { id, name, kind, state, light, climate, air, switchSettings } = device;
    return { id, name, kind, state, light, climate, air, switchSettings };
}

function setting(command: kinds.DeviceCommand): RestoreStep {
    return { action: command.action, command };
}

/** The settings that differ from how it was, for a device that was on. */
function settingSteps(was: DeviceSnapshot, now: kinds.DeviceView): RestoreStep[] {
    const steps: RestoreStep[] = [];
    const light = was.light;
    if (light) {
        const level = light.brightness?.level;
        if (level != null && level >= 1 && level !== now.light?.brightness?.level)
            steps.push(setting({ action: "set-brightness", level }));
        const color = light.color;
        const kelvin = light.temperature?.kelvin;
        if (color?.hue != null && color.saturation) {
            const { hue, saturation } = color;
            if (hue !== now.light?.color?.hue || saturation !== now.light?.color?.saturation)
                steps.push(setting({ action: "set-color", hue, saturation }));
        } else if (kelvin != null) {
            // A color set since then is left only by naming the white again.
            if (kelvin !== now.light?.temperature?.kelvin || now.light?.color?.saturation)
                steps.push(setting({ action: "set-color-temp", kelvin }));
        }
    }
    const climate = was.climate;
    if (climate) {
        const { mode, target, fan, options } = climate;
        if (mode && mode !== now.climate?.mode) steps.push(setting({ action: "set-mode", mode }));
        if (target != null && target !== now.climate?.target)
            steps.push(setting({ action: "set-temperature", target }));
        if (fan && fan !== now.climate?.fan) steps.push(setting({ action: "set-fan", fan }));
        // A unit that drops turbo and quiet when a speed is picked gets them
        // back after the speed is restored.
        const cleared = Boolean(climate.batch && fan && fan !== now.climate?.fan);
        for (const [option, on] of Object.entries(options)) {
            const key = option as keyof typeof options;
            const dropped = cleared && on === true && (key === "turbo" || key === "quiet");
            // Positions say where the louvres were; the swing switch would undo them.
            if (key === "swing" && climate.swings?.vertical !== undefined) continue;
            if (on !== undefined && (dropped || on !== now.climate?.options[key]))
                steps.push(setting({ action: "set-option", option: key, on }));
        }
        for (const axis of kinds.CLIMATE_AXES) {
            const position = climate.swings?.[axis];
            if (position && position !== now.climate?.swings?.[axis])
                steps.push(setting({ action: "set-swing", axis, position }));
        }
    }
    const air = was.air;
    if (air) {
        const { mode, speed, options } = air;
        if (mode && mode !== now.air?.mode) steps.push(setting({ action: "set-mode", mode }));
        if (speed && speed !== now.air?.speed) steps.push(setting({ action: "set-fan", speed }));
        const target = air.humidity?.target;
        if (target != null && target !== now.air?.humidity?.target)
            steps.push(setting({ action: "set-humidity", target }));
        for (const [option, on] of Object.entries(options)) {
            const key = option as keyof typeof options;
            if (on !== undefined && on !== now.air?.options[key])
                steps.push(setting({ action: "set-option", option: key, on }));
        }
    }
    return steps;
}

function backlightSteps(was: DeviceSnapshot, now: kinds.DeviceView): RestoreStep[] {
    const value = was.switchSettings?.indicator;
    if (!value || value === now.switchSettings?.indicator) return [];
    return [setting({ action: "set-option", setting: "indicator", value })];
}

export function planRestore(was: DeviceSnapshot, now: kinds.DeviceView | undefined): RestorePlan {
    if (!now || now.gone) return { failure: "gone" };
    const locks = kinds.acceptsAction(now.kind, "lock");
    const switches = kinds.acceptsAction(now.kind, "turn-off");
    // Something only pressed (a button, a cover's stop) has no state to return to.
    if (!locks && !switches) return { steps: [] };
    if (!now.online) return { failure: "offline" };
    if (!now.controllable) return { failure: "notControllable" };
    if (locks) {
        if (was.state === "locked") return { steps: [{ action: "lock" }] };
        if (was.state !== "unlocked" && was.state !== "unlatched")
            return { failure: "unknownState" };
        return now.state === "locked" ? { failure: "leftLocked" } : { steps: [] };
    }
    const backlight = backlightSteps(was, now);
    if (was.state === "off") return { steps: [{ action: "turn-off" }, ...backlight] };
    if (was.state !== "on")
        return backlight.length > 0 ? { steps: backlight } : { failure: "unknownState" };
    return { steps: [{ action: "turn-on" }, ...settingSteps(was, now), ...backlight] };
}
