/**
 * An automation in the reader's words: one sentence per trigger, condition and
 * step, and one per run of the log.
 *
 * Written as sentences here rather than assembled on screen, for the reason the
 * device history is: the list, the editor's collapsed cards and the run log all
 * say the same thing about the same node, and three screens building it from
 * parts would word it three ways.
 *
 * Pure and client-safe.
 */

import * as kinds from "./device-kinds";
import * as reported from "./reported-states";
import { LITTER_STATUSES } from "./litter-kinds";
import * as auto from "./automation-kinds";
import { blockTitle, durationSeconds, weekdayNames, type Offset } from "@polaris/core";
import type { PlacesTranslator } from "./i18n";
import type { PlacesKey } from "../../messages";
import { placesRefusalText } from "./refusal-text";

/** What the sentences need to know about a device, by id. */
export interface DeviceLookup {
    (id: string): { readonly name: string; readonly kind: string } | undefined;
    /** A room's, a floor's or a label's name, where the screen has them. */
    readonly place?: (kind: string, id: string) => string | undefined;
    /** A camera privacy target's name, where the screen has the targets. */
    readonly privacy?: (target: string) => string | undefined;
}

/** A lookup over a place's devices and, where given, its rooms and floors. */
export function lookupOf(
    devices: readonly { readonly id: string; readonly name: string; readonly kind: string }[],
    rooms: readonly {
        readonly id: string;
        readonly name: string;
        readonly floor: string;
        readonly floorId?: string;
    }[] = [],
    privacyTargets: readonly { readonly target: string; readonly label: string }[] = [],
    labels: readonly { readonly id: string; readonly name: string }[] = []
): DeviceLookup {
    const targetNames = new Map(privacyTargets.map((row) => [row.target, row.label]));
    const byId = new Map(devices.map((device) => [device.id, device]));
    const roomNames = new Map(rooms.map((room) => [room.id, room.name]));
    const floorNames = new Map(
        rooms.flatMap((room) => (room.floorId && room.floor ? [[room.floorId, room.floor]] : []))
    );
    const labelNames = new Map(labels.map((label) => [label.id, label.name]));
    const names: Record<string, ReadonlyMap<string, string>> = {
        room: roomNames,
        floor: floorNames,
        label: labelNames
    };
    return Object.assign((id: string) => byId.get(id), {
        place: (kind: string, id: string) => names[kind]?.get(id),
        privacy: (target: string) => targetNames.get(target)
    });
}

export function triggerKindText(kind: auto.TriggerKind, t: PlacesTranslator): string {
    return t(`automations.triggers.${kind}`);
}

export function conditionKindText(kind: auto.ConditionKind, t: PlacesTranslator): string {
    return t(`automations.conditions.${kind}`);
}

export function stepKindText(kind: auto.StepKind, t: PlacesTranslator): string {
    return t(`automations.steps.${kind}`);
}

/** A maker's property named from its id (`[sub/][location@]resource.key`), so
 *  a sentence reads the same without the device to hand. */
function propertyName(attribute: reported.PropertyAttribute, t: PlacesTranslator): string {
    const id = attribute.slice(reported.PROPERTY_PREFIX.length);
    const [, sub, location, path = ""] = /^(?:([^/]*)\/)?(?:([^@]*)@)?(.*)$/.exec(id) ?? [];
    const key = path.slice(path.indexOf(".") + 1);
    return [sub, location, key]
        .filter((part): part is string => Boolean(part))
        .map((part) => kinds.profileWord(part, t))
        .join(" - ");
}

function climateName(attribute: reported.ClimateAttribute, t: PlacesTranslator): string {
    const name = attribute.slice(reported.CLIMATE_PREFIX.length);
    const option = kinds.CLIMATE_OPTIONS.find((entry) => entry === name);
    if (option) return kinds.climateOptionText(option, t);
    if (name === "fan") return t("devicePanel.climate.fan");
    return t(
        name === "swingVertical"
            ? "devicePanel.climate.vertical"
            : "devicePanel.climate.horizontal"
    );
}

export function attributeText(attribute: auto.AutomationAttribute, t: PlacesTranslator): string {
    if (reported.isProperty(attribute)) return propertyName(attribute, t);
    if (reported.isClimate(attribute)) return climateName(attribute, t);
    return t(`automations.attributes.${attribute}`);
}

/** A figure, as the Watch picker offers it beside the attributes: "Its
 *  temperature" on an air conditioner, "Reading: PM2.5" on a purifier. */
export function figureOptionText(
    kind: string,
    measure: auto.ReadingMeasure | undefined,
    t: PlacesTranslator
): string {
    if (measure) return t("automations.attributes.figure", { measure: measureText(measure, t) });
    return kinds.deviceKind(kind) === "climate"
        ? t("automations.attributes.temperature")
        : t("automations.attributes.number");
}

export function stepActionText(action: auto.StepDeviceAction, t: PlacesTranslator): string {
    if (action === auto.MIRROR) return t("automations.mirror.action");
    if (action === auto.BACKLIGHT_ON) return t("automations.backlightOn");
    if (action === auto.BACKLIGHT_OFF) return t("automations.backlightOff");
    return action === auto.TOGGLE ? t("automations.toggle") : kinds.actionText(action, t);
}

/** One value of an attribute, as the device's own row would show it. */
export function valueText(
    attribute: auto.AutomationAttribute,
    kind: string,
    value: string,
    t: PlacesTranslator
): string {
    if (!value) return t("automations.anyValue");
    if (reported.isFlag(attribute)) {
        const word = reported.FLAG_WORDS.find((entry) => entry === value);
        return word ? t(`automations.flags.${attribute}.${word}`) : value;
    }
    if (reported.isClimate(attribute)) {
        const fan = kinds.CLIMATE_FANS.find((entry) => entry === value);
        const position = kinds.CLIMATE_POSITIONS.find((entry) => entry === value);
        const word =
            value === "yes"
                ? kinds.stateLabel("switch", "on", t)
                : value === "no"
                  ? kinds.stateLabel("switch", "off", t)
                  : attribute === "climate:fan" && fan
                    ? kinds.climateFanText(fan, t)
                    : position
                      ? kinds.climatePositionText(position, t)
                      : value;
        return t("automations.propertyValue", { name: climateName(attribute, t), value: word });
    }
    if (attribute === "status") {
        const litter = LITTER_STATUSES.find((entry) => entry === value);
        if (litter && kind === "litter") return kinds.litterStatusText(litter, t);
        const appliance = kinds.applianceStatus(value);
        return appliance ? kinds.applianceStatusText(appliance, t) : value;
    }
    if (reported.isProperty(attribute)) {
        const yesNo = reported.FLAG_WORDS.find((entry) => entry === value);
        return t("automations.propertyValue", {
            name: propertyName(attribute, t),
            value: yesNo ? t(`devices.profile.${yesNo}`) : kinds.profileWord(value, t)
        });
    }
    if (attribute === "state") return kinds.stateLabel(kind, kinds.deviceState(value), t);
    if (attribute === "door") return kinds.doorText(kinds.doorState(value), t) || value;
    if (attribute === "mode") {
        const mode = kinds.CLIMATE_MODES.find((entry) => entry === value);
        if (mode && !kinds.isAirKind(kind)) return kinds.climateModeText(mode, t);
        const preset = kinds.AIR_MODES.find((entry) => entry === value);
        return preset
            ? kinds.airModeText(preset, t)
            : mode
              ? kinds.climateModeText(mode, t)
              : value;
    }
    if (attribute === "filter") {
        const state = kinds.FILTER_STATES.find((entry) => entry === value);
        return state ? kinds.filterStateText(state, t) : value;
    }
    if (attribute === "online") {
        const word = auto.AVAILABILITY_WORDS.find((entry) => entry === value);
        return word ? t(`automations.availability.${word}`) : value;
    }
    if (attribute === "battery") {
        const word = auto.BATTERY_WORDS.find((entry) => entry === value);
        return word ? t(`automations.battery.${word}`) : value;
    }
    return kinds.readingLine({ value, unit: "" }, t);
}

/**
 * A battery word for one device, with the line it is read against: "Low (at or
 * under 30%)", and the maker's own flag named where that device has one. Without
 * a device it is the bare word.
 */
export function batteryValueText(
    value: string,
    device: auto.BatteryReport | undefined,
    t: PlacesTranslator
): string {
    if (!device) return valueText("battery", "", value, t);
    const percent = auto.batteryLine(device);
    if (value === "ok") return t("automations.battery.okOver", { percent });
    if (value !== "low") return value;
    return auto.makerFlagsBattery(device.vendor)
        ? t("automations.battery.lowAtOrFlag", { percent })
        : t("automations.battery.lowAt", { percent });
}

/** One of a purifier's figures, in the reader's words: "PM2.5", "Filter life". */
export function measureText(measure: auto.ReadingMeasure, t: PlacesTranslator): string {
    if (measure === "filter") return t("automations.measures.filter");
    if (measure === "quality") return t("automations.measures.quality");
    return kinds.airMeasureText(measure, t);
}

/** A device, or one of its figures: "Bedroom purifier" or "PM2.5 of Bedroom
 *  purifier". */
function figureOf(
    device: string,
    measure: auto.ReadingMeasure | undefined,
    t: PlacesTranslator
): string {
    return measure
        ? t("automations.say.figure", { measure: measureText(measure, t), device })
        : device;
}

/** A remote key by name. */
export function tvKeyText(key: kinds.TvKey, t: PlacesTranslator): string {
    return t(`devicePanel.tv.keys.${key}`);
}

/** What a step sets a unit to: "Cool", "24\u00b0", "High", "Swing on". */
export function settingText(setting: auto.StepSetting, t: PlacesTranslator): string {
    const switched = (option: string, on: boolean) =>
        on ? t("automations.settingOn", { option }) : t("automations.settingOff", { option });
    if (setting.action === "press") return tvKeyText(setting.key, t);
    if (setting.action === "launch")
        return setting.app ? kinds.profileWord(kinds.appSlug(setting.app), t) : "?";
    // A purifier's settings first: they are told apart by what they carry.
    if (setting.action === "set-humidity")
        return Number.isFinite(setting.target) ? `${setting.target}%` : "?";
    if ("speed" in setting) return kinds.airSpeedText(setting.speed, t);
    if (
        setting.action === "set-option" &&
        kinds.AIR_OPTIONS.some((entry) => entry === setting.option)
    ) {
        const option = kinds.AIR_OPTIONS.find((entry) => entry === setting.option)!;
        return switched(kinds.airOptionText(option, t), setting.on);
    }
    if (setting.action === "set-mode") {
        const climate = kinds.CLIMATE_MODES.find((entry) => entry === setting.mode);
        if (climate) return kinds.climateModeText(climate, t);
        const preset = kinds.AIR_MODES.find((entry) => entry === setting.mode);
        return preset ? kinds.airModeText(preset, t) : setting.mode;
    }
    switch (setting.action) {
        case "set-temperature":
            return Number.isFinite(setting.target) ? `${setting.target}\u00b0` : "?";
        case "set-fan":
            return "fan" in setting ? kinds.climateFanText(setting.fan, t) : "?";
        case "set-swing":
            return "position" in setting
                ? t("automations.swingTo", {
                      axis: t(`devicePanel.climate.${setting.axis}`),
                      position: kinds.climatePositionText(setting.position, t)
                  })
                : "?";
        case "set-option": {
            const option = kinds.CLIMATE_OPTIONS.find((entry) => entry === setting.option);
            return option ? switched(kinds.climateOptionText(option, t), setting.on) : "?";
        }
    }
}

/** A span of minutes or seconds in the shortest words that say it exactly. */
export function durationText(seconds: number, t: PlacesTranslator): string {
    if (!Number.isFinite(seconds)) return "";
    if (seconds % 3600 === 0) return t("automations.units.hours", { count: seconds / 3600 });
    if (seconds % 60 === 0) return t("automations.units.minutes", { count: seconds / 60 });
    return t("automations.units.seconds", { count: seconds });
}

/** The weekdays of a time, as the fewest words: every day, weekdays, weekends,
 *  or the short names. */
export function daysText(days: readonly number[], t: PlacesTranslator): string {
    const set = [...new Set(days)].sort((a, b) => a - b);
    const which =
        set.length === 7
            ? "every"
            : set.join() === "1,2,3,4,5"
              ? "weekdays"
              : set.join() === "0,6"
                ? "weekends"
                : "other";
    const names = weekdayNames(t.locale, "short");
    // Monday first, which is how a week is read in both languages here.
    const list = [...set]
        .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
        .map((day) => names[day] ?? "")
        .join(", ");
    return t("automations.days", { which, list });
}

const COMPARISON_KEYS: Readonly<Record<auto.Comparison, PlacesKey>> = {
    gt: "automations.compare.gt",
    gte: "automations.compare.gte",
    lt: "automations.compare.lt",
    lte: "automations.compare.lte",
    eq: "automations.compare.eq",
    ne: "automations.compare.ne",
    between: "automations.compare.between",
    outside: "automations.compare.outside"
};

export function comparisonText(
    op: auto.Comparison,
    t: PlacesTranslator,
    measure?: auto.ReadingMeasure
): string {
    // Air quality is a rank where more is worse, so its comparisons are said in
    // those words: "Worse than Moderate", not "Above 3".
    return measure === "quality" ? t(`automations.qualityCompare.${op}`) : t(COMPARISON_KEYS[op]);
}

/** The "for" a block may carry, as its sentence takes it. */
function heldFor(forMinutes: number | undefined, t: PlacesTranslator) {
    return forMinutes
        ? { hasFor: "yes", span: durationText(forMinutes * 60, t) }
        : { hasFor: "no", span: "" };
}

/** A figure's value as a person reads it: the number, or for air quality the
 *  level that rank is. */
export function figureValueText(
    measure: auto.ReadingMeasure | undefined,
    value: number,
    t: PlacesTranslator
): string {
    if (!Number.isFinite(value)) return "?";
    if (measure === "quality") {
        const level = kinds.airQualityAt(value);
        return level ? kinds.airQualityText(level, t) : "?";
    }
    return String(value);
}

function deviceName(
    lookup: DeviceLookup,
    id: string,
    t: PlacesTranslator
): { name: string; kind: string } {
    const found = lookup(id);
    return found
        ? { name: found.name, kind: found.kind }
        : { name: t("automations.missingDevice"), kind: "" };
}

/** A block's devices by name: the one it has, or its first and how many more. */
function setName(
    lookup: DeviceLookup,
    block: {
        deviceId: string;
        targets?: readonly { kind: string; id: string }[];
        only?: readonly string[];
        exclude?: readonly { kind: string; id: string }[];
    },
    t: PlacesTranslator
): { name: string; kind: string } {
    const first = deviceName(lookup, block.deviceId, t);
    const places = auto.placeTargets(block);
    if (places.length > 0) {
        const place = places
            .map((ref) =>
                ref.kind === "place"
                    ? t("automations.say.everywhere")
                    : (lookup.place?.(ref.kind, ref.id) ?? t("automations.fields.placeGone"))
            )
            .join(", ");
        const only = (block.only ?? []).filter((kind): kind is kinds.DeviceKind =>
            (kinds.DEVICE_KINDS as readonly string[]).includes(kind)
        );
        let name =
            only.length > 0
                ? t("automations.say.kindsInPlace", {
                      kinds: [...new Set(only.map((kind) => t(`devices.groups.${kind}`)))].join(
                          ", "
                      ),
                      place
                  })
                : t("automations.say.inPlace", { place });
        const named = (block.targets ?? []).filter((ref) => ref.kind === "device").length;
        if (named > 0) name = t("automations.say.deviceSet", { first: name, count: named });
        const left = auto.excludedTargets(block).length;
        if (left > 0) name = t("automations.say.except", { set: name, count: left });
        return { name, kind: first.kind };
    }
    const more = auto.deviceTargets(block).length - 1;
    if (more < 1) return first;
    return {
        name: t("automations.say.deviceSet", { first: first.name, count: more }),
        kind: first.kind
    };
}

export function describeTrigger(
    trigger: auto.Trigger,
    lookup: DeviceLookup,
    t: PlacesTranslator
): string {
    switch (trigger.kind) {
        case "time":
            return t("automations.say.time", { time: trigger.at, days: daysText(trigger.days, t) });
        case "interval":
            return t("automations.say.interval", { every: durationText(trigger.minutes * 60, t) });
        case "manual":
            return t("automations.say.manual");
        case "sun":
            return t("automations.say.sun", {
                event: trigger.event,
                ...offsetWords(trigger.offset, t)
            });
        case "threshold": {
            const device = setName(lookup, trigger, t);
            return t(
                trigger.measure === "quality"
                    ? "automations.say.qualityThreshold"
                    : "automations.say.threshold",
                {
                    device: figureOf(device.name, trigger.measure, t),
                    direction: trigger.direction,
                    value: figureValueText(trigger.measure, trigger.value, t),
                    upper:
                        trigger.upper === undefined
                            ? ""
                            : figureValueText(trigger.measure, trigger.upper, t),
                    ...heldFor(trigger.forMinutes, t)
                }
            );
        }
        case "change": {
            const device = setName(lookup, trigger, t);
            return t("automations.say.change", {
                device: device.name,
                what: attributeText(trigger.attribute, t),
                from: valueText(trigger.attribute, device.kind, trigger.from, t),
                to: valueText(trigger.attribute, device.kind, trigger.to, t),
                hasFrom: trigger.from ? "yes" : "no",
                hasTo: trigger.to ? "yes" : "no",
                ...heldFor(trigger.forMinutes, t)
            });
        }
        case "stays": {
            const device = setName(lookup, trigger, t);
            return t("automations.say.stays", {
                device: device.name,
                value: valueText(trigger.attribute, device.kind, trigger.is, t),
                span: durationText(trigger.minutes * 60, t)
            });
        }
    }
}

export function describeCondition(
    condition: auto.Condition,
    lookup: DeviceLookup,
    t: PlacesTranslator,
    /** The automation's trigger ids in order, which "Triggered by" numbers. */
    triggerIds: readonly string[] = []
): string {
    switch (condition.kind) {
        case "sun": {
            const edge = (side: { event: auto.SunEdgeEvent; offset?: Offset }) =>
                t("automations.say.sunEdge", { event: side.event, ...offsetWords(side.offset, t) });
            if (condition.after && condition.before)
                return t("automations.say.sunBetween", {
                    after: edge(condition.after),
                    before: edge(condition.before)
                });
            if (condition.before)
                return t("automations.say.sunBefore", { edge: edge(condition.before) });
            return condition.after
                ? t("automations.say.sunAfter", { edge: edge(condition.after) })
                : t("automations.conditions.sun");
        }
        case "triggeredBy": {
            const numbers = condition.triggerIds.map((id) => {
                const at = triggerIds.indexOf(id);
                return at < 0 ? "?" : String(at + 1);
            });
            return t("automations.say.triggeredBy", {
                count: numbers.length,
                numbers: numbers.join(", ")
            });
        }
        case "device": {
            const device = setName(lookup, condition, t);
            return t("automations.say.is", {
                device: device.name,
                value: valueText(condition.attribute, device.kind, condition.is, t),
                negate: condition.negate ? "yes" : "no",
                hasFor: condition.forMinutes ? "yes" : "no",
                span: condition.forMinutes ? durationText(condition.forMinutes * 60, t) : ""
            });
        }
        case "reading": {
            const device = setName(lookup, condition, t);
            const figure = figureOf(device.name, condition.measure, t);
            const value = figureValueText(condition.measure, condition.value, t);
            const held = heldFor(condition.forMinutes, t);
            if (auto.isRangeTest(condition.op)) {
                return t("automations.say.readingRange", {
                    device: figure,
                    op: condition.op,
                    value,
                    upper:
                        condition.upper === undefined
                            ? "?"
                            : figureValueText(condition.measure, condition.upper, t),
                    ...held
                });
            }
            if (condition.measure === "quality") {
                return t("automations.say.qualityReading", {
                    device: figure,
                    op: condition.op,
                    value,
                    ...held
                });
            }
            return t("automations.say.reading", {
                device: figure,
                compare: comparisonText(condition.op, t),
                value,
                ...held
            });
        }
        case "time":
            return t("automations.say.between", { from: condition.from, to: condition.to });
        case "weekday":
            return t("automations.say.on", { days: daysText(condition.days, t) });
    }
}

export function describeStep(
    step: auto.Step,
    lookup: DeviceLookup,
    automationName: (id: string) => string | undefined,
    t: PlacesTranslator
): string {
    switch (step.kind) {
        case "device": {
            const device = setName(lookup, step, t);
            if (step.setting) {
                return t("automations.say.set", {
                    device: device.name,
                    value: settingText(step.setting, t)
                });
            }
            return t("automations.say.act", {
                action: stepActionText(step.do, t),
                device: device.name
            });
        }
        case "delay":
            return t("automations.say.delay", { span: durationText(step.seconds, t) });
        case "wait": {
            const device = setName(lookup, step, t);
            return t("automations.say.wait", {
                device: device.name,
                value: valueText(step.attribute, device.kind, step.is, t),
                span: durationText(step.timeoutMinutes * 60, t)
            });
        }
        case "notify":
            return t("automations.say.notify", { message: step.message });
        case "run":
            return t("automations.say.run", {
                name: automationName(step.automationId) ?? t("automations.missingAutomation")
            });
        case "move": {
            const camera =
                lookup.privacy?.(`camera:${step.cameraId}`) ?? t("automations.say.aCamera");
            return t("automations.say.move", {
                camera,
                position: step.presetName || step.preset
            });
        }
        case "privacy": {
            const target = lookup.privacy?.(step.target) ?? t("automations.say.someCameras");
            return step.on
                ? t("automations.say.privacyOn", { target })
                : t("automations.say.privacyOff", { target });
        }
    }
}

/** Why a run fired, as its log line opens. */
export function describeCause(
    cause: auto.RunCause,
    lookup: DeviceLookup,
    t: PlacesTranslator
): string {
    if (cause.kind === "automation")
        return t("automations.cause.automation", { name: cause.byName ?? "" });
    if (cause.kind === "manual") return t("automations.cause.manual", { name: cause.byUser ?? "" });
    if (cause.kind === "time") return t("automations.cause.time");
    if (cause.kind === "interval") return t("automations.cause.interval");
    if (cause.kind === "sun") return t("automations.cause.sun", { event: cause.event ?? "" });
    const device = deviceName(lookup, cause.deviceId ?? "", t);
    const attribute = cause.attribute ?? "state";
    if (cause.kind === "stays") {
        return t("automations.cause.stays", {
            device: device.name,
            value: valueText(attribute, device.kind, cause.to ?? "", t),
            span: durationText((cause.minutes ?? 0) * 60, t)
        });
    }
    // A rank of air quality reads as its level, not as the number it is kept as.
    const figure = (value: string | undefined) =>
        cause.measure === "quality" && value
            ? figureValueText("quality", Number(value), t)
            : valueText(attribute, device.kind, value ?? "", t);
    const said = {
        device: figureOf(device.name, cause.measure, t),
        from: figure(cause.from),
        to: figure(cause.to)
    };
    // A change or a crossing that had to last says for how long it did.
    return cause.minutes
        ? t("automations.cause.held", { ...said, span: durationText(cause.minutes * 60, t) })
        : t("automations.cause.change", said);
}

export function runStatusText(status: auto.RunStatus, t: PlacesTranslator): string {
    return t(`automations.status.${status}`);
}

/** How a run's status reads at a glance, as the device states do. */
export const RUN_TONES: Readonly<Record<auto.RunStatus, kinds.DeviceTone>> = {
    queued: "muted",
    waiting: "active",
    running: "active",
    succeeded: "success",
    failed: "danger",
    skipped: "muted",
    stopped: "muted",
    refused: "danger",
    limited: "warning"
};

const REASONS = [
    "conditions",
    "owner",
    "loop",
    "limited",
    "disabled",
    "edited",
    "timedOut",
    "step",
    "fault",
    "unreadable"
] as const;

/** Why a run stopped where it did, or nothing when it did not stop early. */
export function reasonText(reason: string | null, t: PlacesTranslator): string {
    if (!reason) return "";
    return (REASONS as readonly string[]).includes(reason)
        ? t(`automations.reasons.${reason as (typeof REASONS)[number]}`)
        : "";
}

const NOTES = [
    "deviceGone",
    "owner",
    "loop",
    "failed",
    "notifyFailed",
    "privacyFailed",
    "camerasGone",
    "moveFailed",
    "automationGone",
    "automationOff",
    "automationHeld",
    "toggleUnknown"
] as const;

/** What one step's result says, in the reader's words: a note Places wrote by
 *  key, or a refusal the device service wrote in English. */
export function stepNoteText(log: auto.StepLog, t: PlacesTranslator): string {
    if (log.said) return placesRefusalText(t, log.said);
    if (log.code && (NOTES as readonly string[]).includes(log.code)) {
        return t(`automations.notes.${log.code as (typeof NOTES)[number]}`);
    }
    return "";
}

export function stepOutcomeText(outcome: auto.StepOutcome, t: PlacesTranslator): string {
    return t(`automations.outcomes.${outcome}`);
}

/** A schema complaint in the reader's words. The schema's messages are keys under
 *  `automations.errors`; anything else is Zod's own English and is replaced with
 *  the generic line rather than shown. */
export function issueText(message: string, t: PlacesTranslator): string {
    return t.has(message) && message.startsWith("automations.errors.")
        ? t(message as PlacesKey)
        : t("automations.errors.broken");
}

/** What "turn it off after a while" is called when it is made for one device:
 *  "Turn off Porch light after 30 minutes", or "Lock Front door after ..." for
 *  a lock. */
export function autoOffName(
    device: { readonly name: string; readonly kind: string },
    minutes: number,
    t: PlacesTranslator
): string {
    const span = t("automations.units.minutes", { count: minutes });
    const name =
        auto.autoOffPlan(device.kind)?.do === "lock"
            ? t("automations.templates.autoOff.lockName", { device: device.name, span })
            : t("automations.templates.autoOff.offName", { device: device.name, span });
    return name.slice(0, auto.LIMITS.name);
}

/** "Turn off Heater when Bedroom goes above 22°". */
export function temperatureOffName(
    device: { readonly name: string },
    source: { readonly name: string },
    direction: "above" | "below",
    value: number,
    t: PlacesTranslator
): string {
    const name = t(`automations.templates.temperatureOff.${direction}Name`, {
        device: device.name,
        source: source.name,
        value
    });
    return name.slice(0, auto.LIMITS.name);
}

/** An offset's words for a sun sentence: whether there is one, how long and
 *  which way. */
function offsetWords(
    offset: Offset | undefined,
    t: PlacesTranslator
): { hasOffset: "yes" | "no"; offset: string; direction: string } {
    const seconds = offset ? durationSeconds(offset) : 0;
    return seconds > 0 && offset
        ? { hasOffset: "yes", offset: durationText(seconds, t), direction: offset.direction }
        : { hasOffset: "no", offset: "", direction: "after" };
}

/** Which of an automation's triggers started a run, as its log shows it: its
 *  position and its own name or sentence. Undefined when the run had none or
 *  that trigger has since been removed. */
export function causeTrigger(
    cause: auto.RunCause,
    triggers: readonly auto.Trigger[],
    lookup: DeviceLookup,
    t: PlacesTranslator
): string | undefined {
    const at = cause.triggerId ? triggers.findIndex((each) => each.id === cause.triggerId) : -1;
    const trigger = triggers[at];
    if (!trigger) return undefined;
    return t("automations.log.byTrigger", {
        number: at + 1,
        name: blockTitle(trigger, describeTrigger(trigger, lookup, t))
    });
}
