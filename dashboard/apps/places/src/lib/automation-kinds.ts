/**
 * What an automation is: the shape the editor draws, the server stores and the
 * engine runs.
 *
 * WHEN one of its triggers happens, IF its conditions hold, THEN its steps run in
 * order. One schema and one normalizer, imported by the editor and by the action
 * that saves, so the form cannot call something fine that the server refuses and
 * the server cannot store something the engine cannot read.
 *
 * Pure and client-safe, like `device-kinds`: the editor imports it, and anything
 * reaching for the database from here would drag Prisma into the browser.
 *
 * The messages in the schema are catalog keys under `automations.errors`, not
 * sentences: the editor and the action translate them for whoever is reading.
 */

import { switchSettingsView } from "./switch-kinds";
import { z } from "zod";
import * as reported from "./reported-states";
import * as kinds from "./device-kinds";
import { parseTarget } from "./privacy-kinds";
import { PRESS_KINDS, parsePressWord } from "./matter-devices";
import {
    automationsListHref,
    automationNodeId,
    behaviourSchema,
    blockBaseShape,
    isTimeZone,
    noticeDeliverySchema,
    offsetSchema,
    durationSeconds,
    quantifierSchema,
    SUN_EVENTS,
    targetRefSchema,
    type Behaviour,
    type Quantifier
} from "@polaris/core";
import type { DeviceAction, DeviceKind, DeviceView } from "./device-kinds";

/** What about a device a trigger, a condition or a wait looks at. A lock has a
 *  bolt and often a door sensor beside it, and "the door opened" is not "the
 *  lock opened"; a sensor has neither and is its reading. An air conditioner
 *  is on or off, and separately cooling or heating - its mode. A purifier has a
 *  mode too, and filters that wear: `filter` is the most worn one's state. */
export const AUTOMATION_ATTRIBUTES = [
    "state",
    "door",
    "reading",
    "mode",
    "filter",
    "online",
    "battery",
    ...reported.FLAG_ATTRIBUTES,
    "status"
] as const;
/** One of those, or a maker's own property (`property:<id>`). */
export type AutomationAttribute =
    | (typeof AUTOMATION_ATTRIBUTES)[number]
    | reported.ClimateAttribute
    | reported.PropertyAttribute;
export const attributeSchema = z.union([
    z.enum(AUTOMATION_ATTRIBUTES),
    z.enum(reported.climateAttributes()),
    reported.propertyAttributeSchema
]);

/** Whether a device is answering. Every device has this, whatever it does. */
export const AVAILABILITY_WORDS = ["online", "offline"] as const;

/** A battery as a trigger or a condition reads it: running low, or not. */
export const BATTERY_WORDS = ["low", "ok"] as const;

/** At or under this share a battery reads as low, unless its own maker says
 *  so first - for a kind with no line of its own below. */
export const BATTERY_LOW_PERCENT = 20;

/** The line somebody can set on one device, as both sides of the wire check it. */
export const BATTERY_LINE_LIMITS = { min: 1, max: 99 } as const;

/**
 * The line per kind of device, where a flat battery costs more than on most.
 * Nuki raise their own critical flag and warn in their app under 20%
 * (help.nuki.io/hc/articles/360015883057), so a lock or an opener is called low
 * at 30%, to warn with room to spare before theirs does. A smoke, gas or
 * leak sensor gets the same margin, by our choice: it is the one nobody notices
 * has gone quiet. A remote or a wall button costs nothing to let run down, so it
 * waits until 15%, the line IKEA hub devices were flagged at before this.
 */
const KIND_LINES: Partial<Readonly<Record<DeviceKind, number>>> = {
    lock: 30,
    opener: 30,
    switch: 15,
    remote: 15
};

/** The safety sensors, by the words their drivers read them in. */
const SAFETY_READINGS: readonly string[] = [
    "Smoke",
    "Carbon monoxide",
    "Gas",
    "Wet",
    "Dry",
    "Clear"
];

/** What a device says about its battery, where it has one, and what decides
 *  the line it is read against. */
export interface BatteryReport {
    readonly batteryPercent?: number | null;
    readonly batteryCritical?: boolean;
    readonly kind?: string;
    readonly vendor?: string;
    readonly reading?: { readonly value: string } | null;
    /** The line set on this device, or null/absent for its kind's. */
    readonly batteryLowPercent?: number | null;
}

/** The line a device's kind is read against when nobody has set one on it. */
export function defaultBatteryLine(device: BatteryReport): number {
    if (!device.kind) return BATTERY_LOW_PERCENT;
    const kind = kinds.deviceKind(device.kind);
    const reading = device.reading?.value ?? "";
    if (kind === "sensor" && (reading === "" || SAFETY_READINGS.includes(reading))) return 30;
    return KIND_LINES[kind] ?? BATTERY_LOW_PERCENT;
}

function validLine(value: number | null | undefined): value is number {
    return (
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= BATTERY_LINE_LIMITS.min &&
        value <= BATTERY_LINE_LIMITS.max
    );
}

/** At or under this share the device's battery reads as low: its own line, or
 *  its kind's. */
export function batteryLine(device: BatteryReport): number {
    return validLine(device.batteryLowPercent)
        ? device.batteryLowPercent
        : defaultBatteryLine(device);
}

/** Whether the device's maker raises a critical flag of its own, which counts as
 *  low whatever the share says. Only Nuki does, of the makes read here. */
export function makerFlagsBattery(vendor: string | undefined): boolean {
    return vendor === "nuki" || vendor?.startsWith("nuki-") === true;
}

/** A battery's word - low or ok - or empty for a device that reports none. */
export function batteryWord(device: BatteryReport): string {
    if (device.batteryCritical) return "low";
    const percent = device.batteryPercent;
    if (typeof percent !== "number" || !Number.isFinite(percent)) return "";
    return percent <= batteryLine(device) ? "low" : "ok";
}

/** Whether a device's battery is low, by the same line automations use. */
export function batteryLow(device: BatteryReport): boolean {
    return batteryWord(device) === "low";
}

export function hasBattery(device: BatteryReport): boolean {
    return batteryWord(device) !== "";
}

/** The door sensor's words that can be waited for. `unknown` and `none` are not
 *  something a door does. */
export const DOOR_WORDS = ["open", "closed"] as const;

/** The states worth reacting to, per kind. `moving` is a lock on its way
 *  somewhere and never where anybody wants it to be; `unknown` is silence. */
const WATCHED_STATES: Readonly<Record<DeviceKind, readonly kinds.DeviceState[]>> = {
    lock: ["locked", "unlocked", "unlatched", "jammed"],
    opener: ["locked", "unlatched"],
    climate: ["on", "off"],
    air: ["on", "off"],
    dehumidifier: ["on", "off"],
    switch: ["on", "off"],
    outlet: ["on", "off"],
    light: ["on", "off"],
    remote: [],
    sensor: [],
    // On while it is cooking, set or paused; off in standby.
    appliance: ["on", "off"],
    // On while it runs a cycle; off while it waits for a cat.
    litter: ["on", "off"],
    // A profiled appliance with a power switch is on or off; one without
    // (a fridge) is never either, and is watched for answering and nothing else.
    machine: ["on", "off"],
    equipment: [],
    tv: ["on", "off"],
    speaker: ["on", "off"]
};

export function watchedStates(kind: string): readonly kinds.DeviceState[] {
    return WATCHED_STATES[kinds.deviceKind(kind)];
}

/** What a kind of device does, before whether it answers and its battery. */
function ownAttributes(kind: string): readonly AutomationAttribute[] {
    const which = kinds.deviceKind(kind);
    if (which === "sensor" || which === "remote") return ["reading"];
    if (which === "equipment") return [];
    if (which === "lock" || which === "opener") return ["state", "door"];
    if (which === "climate") return ["state", "mode"];
    if (which === "air") return ["state", "mode", "filter"];
    if (which === "dehumidifier") return ["state", "mode"];
    return ["state"];
}

/**
 * Which attributes a device has to watch: what its kind does, then whether it
 * is answering, which every device has, then its battery. Given the device, the
 * battery is there only when it reports one; without it, the battery is allowed,
 * so a block saved on one is never refused for a reading the screen lacks.
 */
export function attributesFor(
    kind: string,
    device?: BatteryReport & reported.ReportedSource
): readonly AutomationAttribute[] {
    const battery = device === undefined || hasBattery(device);
    const states = device
        ? (Object.keys(reported.reportedStates(device)) as AutomationAttribute[])
        : [];
    return [
        ...ownAttributes(kind),
        ...states,
        "online",
        ...(battery ? (["battery"] as const) : [])
    ];
}

/** Whether a block may be saved on this attribute of this kind of device. */
export function allowsAttribute(kind: string, attribute: AutomationAttribute): boolean {
    return (
        attributesFor(kind).includes(attribute) ||
        reported.kindReports(kinds.deviceKind(kind), attribute)
    );
}

/**
 * The figures a threshold or a reading condition can compare on a device that
 * reports more than one. A purifier has the dust, the allergen index, the
 * humidity and the room's temperature, `filter` - the least life left in any
 * of its filters, as a share - and `quality`, how good the air is as a rank from
 * 1 (Good) to 6 (Extremely poor), so "Poor or worse" is "at least 4". Anything
 * else has its one reading and no choice to make.
 */
export const READING_MEASURES = [...kinds.AIR_MEASURES, "filter", "quality"] as const;
export type ReadingMeasure = (typeof READING_MEASURES)[number];

export function measuresFor(kind: string): readonly ReadingMeasure[] {
    return kinds.isAirKind(kind) ? READING_MEASURES : [];
}

/**
 * The figures a device has to compare as numbers, which the editor offers
 * beside its attributes: each of a purifier's, the room temperature an air
 * conditioner reads, and a sensor's one reading while that reading is a number.
 * `undefined` is "the device's one reading". A sensor whose reading is a word
 * ("Open") has none: its reading is an attribute, compared as a word.
 */
export function figuresFor(
    kind: string,
    reading?: string | null
): readonly (ReadingMeasure | undefined)[] {
    const which = kinds.deviceKind(kind);
    if (kinds.isAirKind(which)) return READING_MEASURES;
    if (which === "climate") return [undefined];
    // The engine reads the first number in the text, so "21.5" and "21,5" are
    // both a figure; a word is not.
    if (which === "sensor" && reading && /-?\d+(?:[.,]\d+)?/.test(reading)) return [undefined];
    return [];
}

/** The words a mode can be, whichever kind of device it is on. */
const MODE_WORDS: readonly string[] = [
    ...new Set<string>([...kinds.CLIMATE_MODES, ...kinds.AIR_MODES])
];

/** Every word an air conditioner's other settings can be. */
function climateStateWords(): readonly string[] {
    return [...reported.FLAG_WORDS, ...kinds.CLIMATE_FANS, ...kinds.CLIMATE_POSITIONS];
}

/** Whether a kind of device has a number to compare - a sensor's reading, the
 *  room temperature an air conditioner reads, or a purifier's figures. What a
 *  threshold trigger and a reading condition can watch. */
export function measures(kind: string): boolean {
    const which = kinds.deviceKind(kind);
    return which === "sensor" || which === "climate" || kinds.isAirKind(which);
}

/** A step may flip something rather than name where it should end up. Only for
 *  the things with two ends: a lock that is jammed has no "other" state. */
export const TOGGLE = "toggle";
/** A step that makes every device it names do what the device that fired it
 *  just did - on or off. Never offered in the action list: only the "keep in
 *  sync" template writes it. */
export const MIRROR = "mirror";
/** Steps that switch the backlight (indicator light) of a wall switch or a
 *  socket. Sent as that unit's "indicator" setting, the device page's own path. */
export const BACKLIGHT_ON = "backlight-on";
export const BACKLIGHT_OFF = "backlight-off";
/**
 * What a step only means together with its `setting`: "set the option" says
 * nothing until it says which option and to what. Without one the step would
 * run and change nothing, and the run would still read as a success.
 */
export const SETTING_STEP_ACTIONS = [
    "set-mode",
    "set-temperature",
    "set-fan",
    "set-option",
    "set-swing",
    "set-humidity",
    "press",
    "launch"
] as const;

/** Whether a device step that sets something says what, as its own action. */
export function settingMissing(step: { do: string; setting?: { action: string } | undefined }): boolean {
    if (!(SETTING_STEP_ACTIONS as readonly string[]).includes(step.do)) return false;
    return !step.setting || step.setting.action !== step.do;
}

/** The fields a setting carries inside `setting`. */
const SETTING_FIELDS = ["mode", "target", "fan", "speed", "option", "on", "axis", "position", "key", "app"];

/**
 * A device step whose setting was written beside `do` instead of inside
 * `setting` - {do: "set-option", option: "light", on: false} - with those
 * fields moved inside it, the one form a step is stored and run in. Steps saved
 * that way by Polar ran and published as nothing at all. Only moves what is
 * there: a step that names none of a setting's fields is left as it was, and
 * `settingMissing` still refuses it.
 */
export function liftSetting(step: unknown): unknown {
    if (!step || typeof step !== "object" || Array.isArray(step)) return step;
    const value = step as Record<string, unknown>;
    if (value.setting !== undefined) return step;
    if (!(SETTING_STEP_ACTIONS as readonly unknown[]).includes(value.do)) return step;
    const present = SETTING_FIELDS.filter((field) => field in value);
    if (present.length === 0) return step;
    const rest = { ...value };
    const setting: Record<string, unknown> = { action: value.do };
    for (const field of present) {
        setting[field] = value[field];
        delete rest[field];
    }
    return { ...rest, setting };
}

export const STEP_DEVICE_ACTIONS = [
    ...kinds.DEVICE_ACTIONS,
    TOGGLE,
    MIRROR,
    BACKLIGHT_ON,
    BACKLIGHT_OFF
] as const;
export type StepDeviceAction = (typeof STEP_DEVICE_ACTIONS)[number];

/** Whether a kind of device can be told this step: a mirror needs both ends of
 *  on and off. */
export function stepAllowed(
    kind: string,
    action: StepDeviceAction,
    settings?: Pick<kinds.SwitchSettings, "indicators"> | null
): boolean {
    const own = stepActionsFor(kind, settings);
    return action === MIRROR
        ? own.includes("turn-on") && own.includes("turn-off")
        : own.includes(action);
}

/** Stands for the units of a whole room, whose own modes are read one by one. */
export const ANY_BACKLIGHT: Pick<kinds.SwitchSettings, "indicators"> = { indicators: ["on"] };

/** The backlight steps are only a unit's that lists indicator modes. */
export function stepActionsFor(
    kind: string,
    settings?: Pick<kinds.SwitchSettings, "indicators"> | null
): readonly StepDeviceAction[] {
    const own: StepDeviceAction[] = kinds
        .actionsFor(kind)
        .filter((action) => !kinds.LIGHT_ACTIONS.includes(action));
    if (own.includes("turn-on") && own.includes("turn-off")) own.push(TOGGLE);
    if (kinds.isSwitchSettingsKind(kinds.deviceKind(kind)) && settings?.indicators.length)
        own.push(BACKLIGHT_ON, BACKLIGHT_OFF);
    return own;
}

/** The indicator mode a backlight step sends. A unit with no plain "on" lights
 *  up by showing its state, which is how it leaves the factory. */
export function backlightMode(
    action: typeof BACKLIGHT_ON | typeof BACKLIGHT_OFF,
    indicators: readonly kinds.IndicatorMode[]
): kinds.IndicatorMode {
    if (action === BACKLIGHT_OFF) return "off";
    return indicators.includes("on") ? "on" : "status";
}

export function isBacklightStep(
    action: StepDeviceAction
): action is typeof BACKLIGHT_ON | typeof BACKLIGHT_OFF {
    return action === BACKLIGHT_ON || action === BACKLIGHT_OFF;
}

/** What a door or window sensor reads, and a motion sensor: open first, then
 *  movement first. */
export const OPEN_PAIR = ["Open", "Closed"] as const;
export const MOTION_PAIR = ["Movement", "Still"] as const;

/** The two-state words sensors send, in pairs, so a picker can offer the other
 *  half of whatever one is reading now. */
export const READING_PAIRS: readonly (readonly [string, string])[] = [
    OPEN_PAIR,
    ["Locked", "Unlocked"],
    MOTION_PAIR,
    ["Somebody there", "Empty"],
    ["Home", "Away"],
    ["Wet", "Dry"],
    ["Smoke", "Clear"],
    ["Gas", "Clear"],
    ["Carbon monoxide", "Clear"],
    ["Problem", "Fine"],
    ["Connected", "Disconnected"],
    ["Tampered", "Clear"]
];

/** The words worth offering for a sensor reading this now, or none when it is a
 *  number or a word nobody paired. */
export function readingWordsFor(reading: string): readonly string[] {
    const press = parsePressWord(reading);
    if (press) return PRESS_KINDS.map((how) => `button-${press.button}-${how}`);
    const found = READING_PAIRS.filter((pair) => pair.includes(reading));
    return [...new Set(found.flat())];
}

export const LIMITS = {
    name: 80,
    triggers: 8,
    groups: 6,
    conditionsPerGroup: 10,
    steps: 30,
    message: 280,
    /** A week. Longer than that is a calendar, not a delay. */
    delaySeconds: 7 * 24 * 60 * 60,
    /** Minutes an interval or a "for" can span: a week. */
    minutes: 7 * 24 * 60,
    /** How long a step may wait for a device, in minutes: a day. */
    waitMinutes: 24 * 60,
    word: 60,
    /** Devices one trigger or condition can be about. */
    targets: 20,
    /** How far before or after a sun event something can be set: half a day,
     *  past which "before sunset" is the morning. */
    sunOffsetSeconds: 12 * 60 * 60
} as const;

export type { Behaviour, Quantifier };

/** What a block's set can name: a device, or every device in a room, on a
 *  floor, carrying a label or anywhere at the place that answers what the block
 *  asks. A "place" target's id is `PLACE_TARGET`: the block's own place. */
export const TARGET_KINDS = ["device", "room", "floor", "label", "place"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

/** The targets that stand for every device in them, read again on each run. */
export const AREA_KINDS = ["room", "floor", "label", "place"] as const;
export type AreaKind = (typeof AREA_KINDS)[number];

/** What can be left out of what a block's areas hold. */
export const EXCLUDE_KINDS = ["device", "room", "floor", "label"] as const;
export type ExcludeKind = (typeof EXCLUDE_KINDS)[number];

/** The id a "place" target carries: the place the automation is at. */
export const PLACE_TARGET = "all";

const targetsSchema = z
    .array(targetRefSchema.extend({ kind: z.enum(TARGET_KINDS) }))
    .max(LIMITS.targets, "automations.errors.tooMany")
    .optional();

/** Devices, rooms, floors or labels whose devices a block never counts. */
const excludeSchema = z
    .array(targetRefSchema.extend({ kind: z.enum(EXCLUDE_KINDS) }))
    .max(LIMITS.targets, "automations.errors.tooMany")
    .optional();

/** Only these kinds of device out of what a block's areas hold - "the lights of
 *  the kitchen". Absent or empty is every kind that answers the block. */
const onlySchema = z
    .array(z.enum(kinds.DEVICE_KINDS))
    .max(kinds.DEVICE_KINDS.length, "automations.errors.tooMany")
    .optional();

/** The fields every block about devices carries for its set. */
const targetFields = { only: onlySchema, exclude: excludeSchema, targets: targetsSchema };

/**
 * The devices a trigger or a condition is about. `deviceId` is the one every
 * block has had, and every one stored before sets existed is read by it alone;
 * a set lists the rest in `targets`, with `deviceId` kept as its first so an
 * older build reading the block still finds a device in it. Each device once.
 */
export function deviceTargets(block: {
    readonly deviceId: string;
    readonly targets?: readonly { readonly kind: string; readonly id: string }[];
}): string[] {
    const ids = [
        block.deviceId,
        ...(block.targets ?? []).filter((ref) => ref.kind === "device").map((ref) => ref.id)
    ].filter((id) => id.length > 0);
    return [...new Set(ids)];
}

/** The rooms, floors, labels and whole place a block names, in its order. */
export function placeTargets(block: {
    readonly targets?: readonly { readonly kind: string; readonly id: string }[];
}): { kind: AreaKind; id: string }[] {
    return (block.targets ?? []).flatMap((ref) =>
        (AREA_KINDS as readonly string[]).includes(ref.kind)
            ? [{ kind: ref.kind as AreaKind, id: ref.id }]
            : []
    );
}

/** The devices, rooms, floors and labels a block leaves out. */
export function excludedTargets(block: {
    readonly exclude?: readonly { readonly kind: string; readonly id: string }[];
}): { kind: ExcludeKind; id: string }[] {
    return (block.exclude ?? []).flatMap((ref) =>
        (EXCLUDE_KINDS as readonly string[]).includes(ref.kind)
            ? [{ kind: ref.kind as ExcludeKind, id: ref.id }]
            : []
    );
}

/** Whether a block's devices are only known once its place is read: it names
 *  an area, or leaves something out. */
export function expands(block: {
    readonly targets?: readonly { readonly kind: string; readonly id: string }[];
    readonly exclude?: readonly { readonly kind: string; readonly id: string }[];
}): boolean {
    return placeTargets(block).length > 0 || excludedTargets(block).length > 0;
}

/** What a room or a floor is resolved against: the devices at the place with
 *  the room each is in, and the floor each room is on. */
export interface TargetScope {
    readonly devices: readonly {
        readonly id: string;
        readonly kind: string;
        readonly controllable?: boolean;
        readonly roomId?: string | null;
        /** The labels it carries. Absent is none. */
        readonly labelIds?: readonly string[];
        /** Its stored switch settings: whether it has a backlight. */
        readonly switchSettings?: unknown;
    }[];
    readonly rooms: readonly { readonly id: string; readonly floorId?: string }[];
}

export type TargetBlock = {
    readonly kind: string;
    readonly deviceId: string;
    readonly targets?: readonly { readonly kind: string; readonly id: string }[];
    readonly only?: readonly string[];
    readonly exclude?: readonly { readonly kind: string; readonly id: string }[];
};

/** Whether a device answers what a block asks of it: the attribute it watches,
 *  the figure it compares, or the step it takes. */
function answersBlock(block: TargetBlock, device: TargetScope["devices"][number]): boolean {
    const asked = block as TargetBlock & {
        attribute?: AutomationAttribute;
        measure?: ReadingMeasure;
        do?: StepDeviceAction;
    };
    if (block.kind === "threshold" || block.kind === "reading") {
        return (
            measures(device.kind) &&
            (asked.measure === undefined || measuresFor(device.kind).includes(asked.measure))
        );
    }
    if (asked.do !== undefined) {
        return (
            device.controllable !== false &&
            stepAllowed(device.kind, asked.do, switchSettingsView(device.switchSettings))
        );
    }
    return allowsAttribute(device.kind, asked.attribute ?? "state");
}

/** Whether a device is in an area: its room, its room's floor, a label it
 *  carries, or anywhere at the place. */
function within(
    area: { readonly kind: string; readonly id: string },
    device: TargetScope["devices"][number],
    floorOf: ReadonlyMap<string, string>
): boolean {
    const roomId = device.roomId ?? "";
    switch (area.kind) {
        case "room":
            return roomId !== "" && roomId === area.id;
        case "floor":
            return roomId !== "" && floorOf.get(roomId) === area.id;
        case "label":
            return (device.labelIds ?? []).includes(area.id);
        case "place":
            return true;
        default:
            return false;
    }
}

/** A block's devices, and the ones it found but leaves out, as the engine
 *  reads them and the editor counts them. */
export function targetBreakdown(
    block: TargetBlock,
    scope: TargetScope
): { ids: string[]; excluded: string[] } {
    const areas = placeTargets(block);
    const exclude = excludedTargets(block);
    if (areas.length === 0 && exclude.length === 0)
        return { ids: deviceTargets(block), excluded: [] };
    const floorOf = new Map(scope.rooms.map((room) => [room.id, room.floorId ?? ""]));
    const only = new Set(block.only ?? []);
    // A block naming an area keeps `deviceId` only for a build from before areas
    // could be named, so a device that has since left the room is not counted.
    const found =
        areas.length > 0
            ? (block.targets ?? []).filter((ref) => ref.kind === "device").map((ref) => ref.id)
            : deviceTargets(block);
    for (const area of areas) {
        for (const device of scope.devices) {
            if (only.size > 0 && !only.has(device.kind)) continue;
            if (within(area, device, floorOf) && answersBlock(block, device)) found.push(device.id);
        }
    }
    const byId = new Map(scope.devices.map((device) => [device.id, device]));
    const left = (id: string): boolean => {
        const device = byId.get(id);
        return exclude.some((ref) =>
            ref.kind === "device" ? ref.id === id : device ? within(ref, device, floorOf) : false
        );
    };
    const ids: string[] = [];
    const excluded: string[] = [];
    for (const id of new Set(found.filter((each) => each.length > 0)))
        (left(id) ? excluded : ids).push(id);
    return { ids, excluded };
}

/**
 * The devices a block is about once its areas are read: the devices it names,
 * then each device in a room, on a floor, with a label or at the place that it
 * names, of a kind it keeps and answering what it asks - less everything it
 * leaves out, each once. A block naming no area and leaving nothing out is
 * `deviceTargets`. Read on every run, so a light added to the room later counts.
 */
export function resolvedTargets(block: TargetBlock, scope: TargetScope): string[] {
    return targetBreakdown(block, scope).ids;
}

/** A block with its rooms and floors read into the devices they hold, as the
 *  engine runs it: its first as its device, the rest as its set. A room with
 *  nothing in it that answers leaves the block about no device at all. */
export function resolveTargets<T extends TargetBlock>(block: T, scope: TargetScope): T {
    if (!expands(block)) return block;
    const ids = resolvedTargets(block, scope);
    const { targets: _was, only: _only, exclude: _exclude, ...rest } = block;
    return {
        ...rest,
        deviceId: ids[0] ?? "",
        ...(ids.length > 1 ? { targets: ids.map((id) => ({ kind: "device" as const, id })) } : {})
    } as unknown as T;
}

function blocksOf(definition: AutomationDefinition): TargetBlock[] {
    return [
        ...definition.triggers,
        ...definition.conditions.groups.flatMap((group) => group.items),
        ...definition.actions
    ] as unknown as TargetBlock[];
}

/** The rooms, floors, labels and place an automation names or leaves out,
 *  anywhere in it. */
export function namedPlaces(definition: AutomationDefinition): { kind: string; id: string }[] {
    return blocksOf(definition).flatMap((block) => [
        ...placeTargets(block),
        ...excludedTargets(block).filter((ref) => ref.kind !== "device")
    ]);
}

/** Whether anything in an automation is only known once its place is read. */
export function namesPlaces(definition: AutomationDefinition): boolean {
    return blocksOf(definition).some((block) => expands(block));
}

/** An automation with every room and floor it names read into devices. */
export function resolveDefinition(
    definition: AutomationDefinition,
    scope: TargetScope
): AutomationDefinition {
    if (!namesPlaces(definition)) return definition;
    const each = <T>(block: T): T =>
        block && typeof block === "object" && "deviceId" in block
            ? (resolveTargets(block as unknown as TargetBlock, scope) as unknown as T)
            : block;
    return {
        ...definition,
        triggers: definition.triggers.map(each),
        conditions: {
            ...definition.conditions,
            groups: definition.conditions.groups.map((group) => ({
                ...group,
                items: group.items.map(each)
            }))
        },
        actions: definition.actions.map(each)
    };
}

/** A block pointed at `ids`: the first as its device, all of them as its set
 *  once there is more than one, and no set at all for one. */
export function withTargets<T extends { deviceId: string; targets?: unknown }>(
    block: T,
    ids: readonly string[]
): T {
    const unique = [...new Set(ids.filter((id) => id.length > 0))];
    const { targets: _was, ...rest } = block;
    const first = unique[0] ?? block.deviceId;
    if (unique.length < 2) return { ...rest, deviceId: first } as T;
    return {
        ...rest,
        deviceId: first,
        targets: unique.map((id) => ({ kind: "device" as const, id }))
    } as T;
}

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;
/** How a reading condition tests a figure: against one line, or inside or
 *  outside a range (both ends inside). */
export const COMPARISONS = ["gt", "gte", "lt", "lte", "eq", "ne", "between", "outside"] as const;
export type Comparison = (typeof COMPARISONS)[number];

/** Whether a reading condition's test needs a range rather than a line. */
export function isRangeTest(op: Comparison): boolean {
    return op === "between" || op === "outside";
}

// --- the schema -------------------------------------------------------------

// Any id the central engine accepts for a node: a trigger's is its node's, and a
// narrower rule here drops that trigger unread, so it never fires.
const nodeId = z.string().regex(/^[\w-]{1,64}$/, "automations.errors.broken");
const clock = z
    .string({ required_error: "automations.errors.time" })
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "automations.errors.time");
const days = z
    .array(z.number().int().min(0).max(6), { required_error: "automations.errors.days" })
    .min(1, "automations.errors.days")
    .max(7);
const deviceRef = z
    .string({ required_error: "automations.errors.device" })
    .min(1, "automations.errors.device")
    .max(64);
const attribute = attributeSchema;
const word = z.string().max(LIMITS.word, "automations.errors.tooLong");
const needed = word.min(1, "automations.errors.state");

/** A whole number within bounds, where an empty field (NaN) is "fill this in"
 *  rather than a type error nobody can read. */
function count(min: number, max: number, tooSmall = "automations.errors.tooSmall") {
    return z
        .number({
            required_error: "automations.errors.number",
            invalid_type_error: "automations.errors.number"
        })
        .int("automations.errors.whole")
        .min(min, tooSmall)
        .max(max, "automations.errors.tooBig");
}

const amount = z
    .number({
        required_error: "automations.errors.number",
        invalid_type_error: "automations.errors.number"
    })
    .finite("automations.errors.number")
    .min(-1e9, "automations.errors.tooSmall")
    .max(1e9, "automations.errors.tooBig");

/**
 * What a step that sets something sets it to. The same shapes as a device
 * command (`climateCommandSchema`, `airCommandSchema`), with this editor's own
 * messages; whether the unit has it - and whether it is that unit's kind's - is
 * for `deviceIssues` to say, against the unit itself.
 */
const settingError = { errorMap: () => ({ message: "automations.errors.setting" }) };
const climateSettingSchema = z.discriminatedUnion(
    "action",
    [
        z.object({
            action: z.literal("set-mode"),
            mode: z.enum(kinds.CLIMATE_MODES, settingError)
        }),
        z.object({ action: z.literal("set-temperature"), target: amount }),
        z.object({ action: z.literal("set-fan"), fan: z.enum(kinds.CLIMATE_FANS, settingError) }),
        z.object({
            action: z.literal("set-option"),
            option: z.enum(kinds.CLIMATE_OPTIONS, settingError),
            on: z.boolean(settingError)
        }),
        z.object({
            action: z.literal("set-swing"),
            axis: z.enum(kinds.CLIMATE_AXES, settingError),
            position: z.enum(kinds.CLIMATE_POSITIONS, settingError)
        })
    ],
    settingError
);
const airSettingSchema = z.discriminatedUnion(
    "action",
    [
        z.object({ action: z.literal("set-mode"), mode: z.enum(kinds.AIR_MODES, settingError) }),
        z.object({ action: z.literal("set-fan"), speed: z.enum(kinds.AIR_SPEEDS, settingError) }),
        z.object({
            action: z.literal("set-option"),
            option: z.enum(kinds.AIR_OPTIONS, settingError),
            on: z.boolean(settingError)
        }),
        z.object({ action: z.literal("set-humidity"), target: amount })
    ],
    settingError
);
/** A TV's: the remote key pressed, or the app opened. */
const tvSettingSchema = z.discriminatedUnion(
    "action",
    [
        z.object({ action: z.literal("press"), key: z.enum(kinds.TV_KEYS, settingError) }),
        z.object({
            action: z.literal("launch"),
            app: z.string(settingError).trim().min(1, "automations.errors.setting").max(60)
        })
    ],
    settingError
);
type TvSetting = z.infer<typeof tvSettingSchema>;
type ClimateSetting = z.infer<typeof climateSettingSchema>;
type AirSetting = z.infer<typeof airSettingSchema>;

/** Whether a setting is shaped as a purifier's: it carries what only a purifier
 *  has. A mode both kinds share reads as an air conditioner's here and is
 *  checked as the device's own kind's by `deviceIssues`. */
function airShaped(value: unknown): boolean {
    if (!value || typeof value !== "object") return false;
    const setting = value as Record<string, unknown>;
    if ("speed" in setting || setting.action === "set-humidity") return true;
    if (setting.action === "set-option")
        return (kinds.AIR_OPTIONS as readonly unknown[]).includes(setting.option);
    if (setting.action === "set-mode") {
        return (
            (kinds.AIR_MODES as readonly unknown[]).includes(setting.mode) &&
            !(kinds.CLIMATE_MODES as readonly unknown[]).includes(setting.mode)
        );
    }
    return false;
}

/** Either kind's setting, checked by the one it is shaped as - so a complaint
 *  is about the field that is wrong rather than "neither kind". */
const settingSchema = z.unknown().transform((value, context): StepSetting => {
    const action = (value as { action?: unknown } | null)?.action;
    const schema =
        action === "press" || action === "launch"
            ? tvSettingSchema
            : airShaped(value)
              ? airSettingSchema
              : climateSettingSchema;
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues)
        context.addIssue({ ...issue, message: issue.message } as z.IssueData);
    return z.NEVER;
});

export type StepSetting = ClimateSetting | AirSetting | TvSetting;

/** The field of a setting its value is in, which is where a complaint about it
 *  is drawn. */
export function settingField(setting: StepSetting): string {
    if ("key" in setting) return "key";
    if ("app" in setting) return "app";
    if ("mode" in setting) return "mode";
    if ("fan" in setting) return "fan";
    if ("speed" in setting) return "speed";
    if ("option" in setting) return "option";
    if ("position" in setting) return "position";
    return "target";
}

/** A block's own name and note, kept through a save. Places runs every block,
 *  so the switch that skips one is not taken here yet. */
const blockBase = { alias: blockBaseShape.alias, note: blockBaseShape.note };

/** The sun events a condition compares with: the sun is up or it is not. */
export const SUN_EDGES = ["sunrise", "sunset"] as const;
export type SunEdgeEvent = (typeof SUN_EDGES)[number];

/** How far before or after a sun event: the shared offset, in whole units and
 *  within half a day. Absent is the moment itself. */
const sunOffset = offsetSchema
    .extend({ amount: count(0, 100_000) })
    .refine(
        (offset) => durationSeconds(offset) <= LIMITS.sunOffsetSeconds,
        "automations.errors.tooBig"
    );

/** One side of a sun condition: after (or before) this event, moved by this. */
const sunEdge = z.object({
    event: z.enum(SUN_EDGES, { errorMap: () => ({ message: "automations.errors.state" }) }),
    offset: sunOffset.optional()
});

/** How a threshold trigger watches a figure: across a line, or into or out of a range. */
export const THRESHOLD_DIRECTIONS = ["above", "below", "between", "outside"] as const;
export type ThresholdDirection = (typeof THRESHOLD_DIRECTIONS)[number];

/** Whether a threshold direction needs a range rather than a line. */
export function isRange(direction: ThresholdDirection): boolean {
    return direction === "between" || direction === "outside";
}

export const triggerSchema = z.discriminatedUnion("kind", [
    z.object({ id: nodeId, ...blockBase, kind: z.literal("time"), at: clock, days }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("interval"),
        minutes: count(1, LIMITS.minutes)
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("change"),
        deviceId: deviceRef,
        ...targetFields,
        targets: targetsSchema.describe(
            // i18n-ignore read by the calling model, not shown to a person
            'More devices this same trigger watches, as [{kind: "device", id}]: a change to any of them fires it. Use one trigger for several devices, never one per device.'
        ),
        /** For a set: each device's change, the first one's, or the last one's. */
        behaviour: behaviourSchema.optional(),
        attribute: attribute.describe(
            // i18n-ignore read by the calling model, not shown to a person
            'What is watched. "state" is power or lock state, with the words "on", "off", "locked", "unlocked" and the like.'
        ),
        from: word.default("").describe(
            // i18n-ignore read by the calling model, not shown to a person
            'The word it changes from. "" (or left out) is any.'
        ),
        to: word.default("").describe(
            // i18n-ignore read by the calling model, not shown to a person
            'The word it changes to. "" (or left out) is any: on and off both fire it.'
        ),
        /** Fires only once the change has lasted this long, not the moment it happens. */
        forMinutes: count(1, LIMITS.minutes).optional()
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("stays"),
        deviceId: deviceRef,
        ...targetFields,
        behaviour: behaviourSchema.optional(),
        attribute,
        is: needed,
        // Zero is "the moment it happens", which is what "A device changes"
        // is for - so the complaint says so instead of only "too small".
        minutes: count(1, LIMITS.minutes, "automations.errors.staysRightAway")
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("threshold"),
        deviceId: deviceRef,
        ...targetFields,
        behaviour: behaviourSchema.optional(),
        /** "between" fires on coming into `value`..`upper`, "outside" on leaving it. */
        direction: z.enum(THRESHOLD_DIRECTIONS),
        value: amount,
        /** The top of the range, for "between" and "outside" only. */
        upper: amount.optional(),
        /** Which of a purifier's figures; absent for a device's one reading. */
        measure: z.enum(READING_MEASURES).optional(),
        /** Fires only once the figure has stayed past the line this long. */
        forMinutes: count(1, LIMITS.minutes).optional()
    }),
    z.object({ id: nodeId, ...blockBase, kind: z.literal("manual") }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("sun"),
        event: z.enum(SUN_EVENTS, { errorMap: () => ({ message: "automations.errors.state" }) }),
        offset: sunOffset.optional()
    })
]);

export const conditionSchema = z.discriminatedUnion("kind", [
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("device"),
        deviceId: deviceRef,
        ...targetFields,
        /** For a set: any of its devices, or all of them. */
        quantifier: quantifierSchema.optional(),
        attribute,
        is: needed,
        negate: z.boolean(),
        /** Passes only once the device has been that way for this long. */
        forMinutes: count(1, LIMITS.minutes).optional()
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("reading"),
        deviceId: deviceRef,
        ...targetFields,
        quantifier: quantifierSchema.optional(),
        op: z.enum(COMPARISONS),
        value: amount,
        /** The top of the range, for "between" and "outside" only. */
        upper: amount.optional(),
        measure: z.enum(READING_MEASURES).optional(),
        /** Passes only once the figure has passed the test for this long. */
        forMinutes: count(1, LIMITS.minutes).optional()
    }),
    z.object({ id: nodeId, ...blockBase, kind: z.literal("time"), from: clock, to: clock }),
    z.object({ id: nodeId, ...blockBase, kind: z.literal("weekday"), days }),
    /** After one sun event, before one, or both. After sunset and before
     *  sunrise is the night, across midnight; any other pair is one day. */
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("sun"),
        after: sunEdge.optional(),
        before: sunEdge.optional()
    }),
    /** Passes when the run was started by one of these triggers, by id. */
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("triggeredBy"),
        triggerIds: z
            .array(nodeId)
            .min(1, "automations.errors.noTriggerPicked")
            .max(LIMITS.triggers, "automations.errors.tooMany")
    })
]);

const match = z.enum(["all", "any"]);

export const conditionGroupSchema = z.object({
    id: nodeId,
    ...blockBase,
    match,
    items: z
        .array(conditionSchema)
        .min(1, "automations.errors.emptyGroup")
        .max(LIMITS.conditionsPerGroup, "automations.errors.tooMany")
});

export const actionSchema = z.discriminatedUnion("kind", [
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("device"),
        deviceId: deviceRef,
        /** More devices, a room or a floor, each told the same. */
        ...targetFields,
        do: z
            .enum(STEP_DEVICE_ACTIONS, {
                errorMap: () => ({ message: "automations.errors.action" })
            })
            .describe(
                // i18n-ignore read by the calling model, not shown to a person
                'What each device is told. mirror keeps devices the same: every device named is switched to whatever the device that fired the run is now (on or off), those already there are left alone, and it does not set itself off again. To keep several switches or lights together use exactly two nodes: one change trigger on all of them (attribute "state", from "", to "") and one mirror step naming all of them. backlight-on and backlight-off switch the backlight (indicator light) of a wall switch or socket that has one, without touching its power. Name several devices in targets. For all but some, use targets [{kind: "place", id: "all"}] with only and exclude.'
            ),
        /** What to set, for the actions that set something. */
        setting: settingSchema
            .optional()
            .describe(
                // i18n-ignore read by the calling model, not shown to a person
                `Required when do is one of ${SETTING_STEP_ACTIONS.join(", ")}, and its action is that same value. Shapes: {action:"set-mode", mode}, {action:"set-temperature", target:number}, {action:"set-fan", fan} (a purifier: speed), {action:"set-option", option, on:boolean} with option one of ${[...new Set([...kinds.CLIMATE_OPTIONS, ...kinds.AIR_OPTIONS])].join(", ")} (light is the unit's own display light, not its power), {action:"set-swing", axis, position}, {action:"set-humidity", target:number}, {action:"press", key}, {action:"launch", app}. Never put these fields beside do.`
            )
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("delay"),
        seconds: count(1, LIMITS.delaySeconds)
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("wait"),
        deviceId: deviceRef,
        ...targetFields,
        /** For a set: until any of its devices is that way, or all of them. */
        quantifier: quantifierSchema.optional(),
        attribute,
        is: needed,
        timeoutMinutes: count(1, LIMITS.waitMinutes),
        onTimeout: z.enum(["stop", "continue"])
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("notify"),
        message: z
            .string()
            .min(1, "automations.errors.message")
            .max(LIMITS.message, "automations.errors.tooLong"),
        /** Where it is delivered; left out, the bell, as before there was a choice. */
        delivery: noticeDeliverySchema.optional()
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("run"),
        automationId: z
            .string({ required_error: "automations.errors.automation" })
            .min(1, "automations.errors.automation")
            .max(64)
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("privacy"),
        /** A camera, room, set, zone or place, written as privacy-kinds does. */
        target: z
            .string({ required_error: "automations.errors.privacyTarget" })
            .max(300)
            .refine((value) => parseTarget(value) !== null, "automations.errors.privacyTarget"),
        /** True turns privacy on, false off. */
        on: z.boolean()
    }),
    z.object({
        id: nodeId,
        ...blockBase,
        kind: z.literal("move"),
        /** The pan-tilt camera to turn. */
        cameraId: z
            .string({ required_error: "automations.errors.moveCamera" })
            .uuid("automations.errors.moveCamera"),
        /** A position saved on the camera: its token, as the camera names it. */
        preset: z
            .string({ required_error: "automations.errors.movePosition" })
            .min(1, "automations.errors.movePosition")
            .max(64),
        /** The position's name when it was chosen, for the sentence. */
        presetName: z.string().max(100).optional()
    })
]);

export const definitionSchema = z
    .object({
        /** The zone its times are read in. Never `auto`: that is whatever device
         *  is looking, and the server running this at 07:00 is not looking. */
        timeZone: z
            .string()
            .min(1, "automations.errors.timeZone")
            .refine((zone) => zone !== "auto" && isTimeZone(zone), "automations.errors.timeZone"),
        triggers: z
            .array(triggerSchema)
            .min(1, "automations.errors.noTrigger")
            .max(LIMITS.triggers, "automations.errors.tooMany"),
        conditions: z.object({
            match,
            groups: z.array(conditionGroupSchema).max(LIMITS.groups, "automations.errors.tooMany")
        }),
        actions: z
            .array(actionSchema)
            .min(1, "automations.errors.noStep")
            .max(LIMITS.steps, "automations.errors.tooMany")
    })
    .superRefine((definition, context) => {
        const seen = new Set<string>();
        const nodes: { id: string; path: (string | number)[] }[] = [
            ...definition.triggers.map((node, index) => ({
                id: node.id,
                path: ["triggers", index]
            })),
            ...definition.conditions.groups.flatMap((group, index) => [
                { id: group.id, path: ["conditions", "groups", index] },
                ...group.items.map((node, item) => ({
                    id: node.id,
                    path: ["conditions", "groups", index, "items", item]
                }))
            ]),
            ...definition.actions.map((node, index) => ({ id: node.id, path: ["actions", index] }))
        ];
        for (const node of nodes) {
            if (seen.has(node.id)) {
                context.addIssue({
                    code: "custom",
                    path: node.path,
                    message: "automations.errors.broken"
                });
            }
            seen.add(node.id);
        }

        definition.triggers.forEach((trigger, index) => {
            const at = ["triggers", index];
            if (trigger.kind === "change") {
                checkWord(context, trigger.attribute, trigger.from, [...at, "from"], true);
                checkWord(context, trigger.attribute, trigger.to, [...at, "to"], true);
                // "From X to X" is read as "from any other value to X" (the
                // engine's `same(trigger.from, trigger.to)`), so one saved
                // before the editor stopped offering it still runs.
            }
            if (trigger.kind === "stays") {
                checkWord(context, trigger.attribute, trigger.is, [...at, "is"], false);
            }
            if (trigger.kind === "threshold") {
                checkFigure(context, trigger, at);
                checkRange(context, isRange(trigger.direction), trigger, at);
            }
        });

        definition.conditions.groups.forEach((group, index) =>
            group.items.forEach((condition, item) => {
                const at = ["conditions", "groups", index, "items", item];
                if (condition.kind === "device") {
                    checkWord(context, condition.attribute, condition.is, [...at, "is"], false);
                }
                if (condition.kind === "reading") {
                    checkFigure(context, condition, at);
                    checkRange(context, isRangeTest(condition.op), condition, at);
                }
                if (condition.kind === "sun" && !condition.after && !condition.before) {
                    context.addIssue({
                        code: "custom",
                        path: [...at, "after"],
                        message: "automations.errors.sunEdge"
                    });
                }
                if (
                    condition.kind === "triggeredBy" &&
                    condition.triggerIds.some(
                        (id) => !definition.triggers.some((trigger) => trigger.id === id)
                    )
                ) {
                    // A trigger since removed: the editor offers to uncheck it.
                    context.addIssue({
                        code: "custom",
                        path: [...at, "triggerIds"],
                        message: "automations.errors.triggerGone"
                    });
                }
                if (condition.kind === "time" && condition.from === condition.to) {
                    context.addIssue({
                        code: "custom",
                        path: [...at, "to"],
                        message: "automations.errors.sameTime"
                    });
                }
            })
        );

        definition.actions.forEach((action, index) => {
            if (action.kind === "wait") {
                checkWord(context, action.attribute, action.is, ["actions", index, "is"], false);
            }
            if (action.kind === "device") {
                const needs =
                    action.do !== TOGGLE &&
                    action.do !== MIRROR &&
                    !isBacklightStep(action.do) &&
                    kinds.needsCommand(action.do);
                // A setting goes with the action that sets it, and only there:
                // "set the mode" with no mode, or a temperature riding on "turn
                // off", is a step that cannot say what it does.
                if (needs ? action.setting?.action !== action.do : action.setting !== undefined) {
                    context.addIssue({
                        code: "custom",
                        path: ["actions", index, "setting"],
                        message: "automations.errors.setting"
                    });
                }
                // Keeping one device level with itself is not a mirror.
                if (action.do === MIRROR && !expands(action) && deviceTargets(action).length < 2) {
                    context.addIssue({
                        code: "custom",
                        path: ["actions", index, "targets"],
                        message: "automations.errors.mirrorNeedsTwo"
                    });
                }
            }
        });
    });

/** Air quality is compared as a level's rank, so it has to be one: a 3.5 is
 *  no level at all. */
function checkFigure(
    context: z.RefinementCtx,
    node: { readonly measure?: ReadingMeasure; readonly value: number },
    path: (string | number)[]
): void {
    if (node.measure === "quality" && kinds.airQualityAt(node.value) === null) {
        context.addIssue({
            code: "custom",
            path: [...path, "value"],
            message: "automations.errors.state"
        });
    }
}

/** A range needs its top, above its bottom; a line has none. */
function checkRange(
    context: z.RefinementCtx,
    ranged: boolean,
    node: { readonly value: number; readonly upper?: number },
    path: (string | number)[]
): void {
    if (!ranged) return;
    if (node.upper === undefined || !Number.isFinite(node.upper)) {
        context.addIssue({
            code: "custom",
            path: [...path, "upper"],
            message: "automations.errors.upper"
        });
    } else if (node.upper <= node.value) {
        context.addIssue({
            code: "custom",
            path: [...path, "upper"],
            message: "automations.errors.upperBelow"
        });
    }
}

/** A state or door word has to be one this app knows; a reading is whatever the
 *  sensor sends. Empty is allowed where "any" is meant. */
export function checkWord(
    context: z.RefinementCtx,
    attribute: AutomationAttribute,
    value: string,
    path: (string | number)[],
    emptyIsAny: boolean
): void {
    if (!value) {
        if (!emptyIsAny)
            context.addIssue({ code: "custom", path, message: "automations.errors.state" });
        return;
    }
    const known =
        attribute === "state"
            ? (kinds.DEVICE_STATES as readonly string[]).includes(value)
            : attribute === "door"
              ? (DOOR_WORDS as readonly string[]).includes(value)
              : attribute === "mode"
                ? MODE_WORDS.includes(value)
                : attribute === "filter"
                  ? (kinds.FILTER_STATES as readonly string[]).includes(value)
                  : attribute === "online"
                    ? (AVAILABILITY_WORDS as readonly string[]).includes(value)
                    : attribute === "battery"
                      ? (BATTERY_WORDS as readonly string[]).includes(value)
                      : reported.isFlag(attribute)
                        ? (reported.FLAG_WORDS as readonly string[]).includes(value)
                        : attribute === "status"
                          ? reported.STATUS_WORDS.includes(value)
                          : reported.isClimate(attribute)
                            ? climateStateWords().includes(value)
                            : true;
    if (!known) context.addIssue({ code: "custom", path, message: "automations.errors.state" });
}

export const automationInputSchema = z.object({
    name: z
        .string({ required_error: "automations.errors.name" })
        .min(1, "automations.errors.name")
        .max(LIMITS.name, "automations.errors.tooLong"),
    enabled: z.boolean(),
    placeId: z.string().min(1, "automations.errors.place").max(64),
    definition: definitionSchema
});

export type AutomationInput = z.infer<typeof automationInputSchema>;
export type AutomationDefinition = z.infer<typeof definitionSchema>;
export type Trigger = z.infer<typeof triggerSchema>;
export type TriggerKind = Trigger["kind"];
export type Condition = z.infer<typeof conditionSchema>;
export type ConditionKind = Condition["kind"];
export type ConditionGroup = z.infer<typeof conditionGroupSchema>;
export type Step = z.infer<typeof actionSchema>;
export type StepKind = Step["kind"];

export const TRIGGER_KINDS: readonly TriggerKind[] = [
    "change",
    "stays",
    "threshold",
    "time",
    "sun",
    "interval",
    "manual"
];
export const CONDITION_KINDS: readonly ConditionKind[] = [
    "device",
    "reading",
    "time",
    "weekday",
    "sun",
    "triggeredBy"
];
export const STEP_KINDS: readonly StepKind[] = [
    "device",
    "delay",
    "wait",
    "notify",
    "run",
    "privacy",
    "move"
];

// --- normalizing ------------------------------------------------------------

/** "7:5", " 07:05 " and "0705" are the same time, written one way. */
export function normalizeClock(value: unknown): unknown {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    const parts = /^(\d{1,2})[:.h]?(\d{2})$/.exec(trimmed) ?? /^(\d{1,2}):(\d{1,2})$/.exec(trimmed);
    if (!parts) return trimmed;
    return `${parts[1]!.padStart(2, "0")}:${parts[2]!.padStart(2, "0")}`;
}

/** A number from a field or from JSON: a numeric string becomes the number, an
 *  empty one is left missing so the schema can say "fill this in". */
function normalizeNumber(value: unknown): unknown {
    if (typeof value === "string") {
        const trimmed = value.trim().replace(",", ".");
        if (!trimmed) return Number.NaN;
        const parsed = Number(trimmed);
        return Number.isNaN(parsed) ? Number.NaN : parsed;
    }
    return value;
}

function normalizeDays(value: unknown): unknown {
    if (!Array.isArray(value)) return value;
    const numbers = value.map((day) => normalizeNumber(day));
    if (!numbers.every((day) => typeof day === "number")) return value;
    return [...new Set(numbers as number[])].sort((a, b) => a - b);
}

function trimmed(value: unknown): unknown {
    return typeof value === "string" ? value.trim() : value;
}

const NUMBER_FIELDS = ["minutes", "value", "upper", "seconds", "timeoutMinutes", "forMinutes"];
const WORD_FIELDS = ["deviceId", "from", "to", "is", "message", "automationId"];
const CLOCK_FIELDS = ["at", "from", "to"];

function normalizeNode(node: unknown, clocks: boolean): unknown {
    if (!node || typeof node !== "object" || Array.isArray(node)) return node;
    const value = { ...(liftSetting(node) as Record<string, unknown>) };
    for (const field of WORD_FIELDS) if (field in value) value[field] = trimmed(value[field]);
    if (clocks)
        for (const field of CLOCK_FIELDS)
            if (field in value) value[field] = normalizeClock(value[field]);
    for (const field of NUMBER_FIELDS)
        if (field in value) value[field] = normalizeNumber(value[field]);
    if ("days" in value) value.days = normalizeDays(value.days);
    const setting = value.setting;
    if (setting && typeof setting === "object" && !Array.isArray(setting) && "target" in setting) {
        value.setting = {
            ...setting,
            target: normalizeNumber((setting as { target: unknown }).target)
        };
    }
    return value;
}

/**
 * Everything an automation is put through before it is checked, in the editor as
 * it is typed and in the action as it arrives. Trims every string, writes times
 * one way, turns numeric text into numbers, sorts the weekdays. Never fills in a
 * missing value: a check that cannot fail is not a check.
 */
export function normalizeAutomationInput(input: unknown): unknown {
    if (!input || typeof input !== "object" || Array.isArray(input)) return input;
    const value = { ...(input as Record<string, unknown>) };
    value.name = trimmed(value.name);
    value.placeId = trimmed(value.placeId);
    const definition = value.definition;
    if (definition && typeof definition === "object" && !Array.isArray(definition)) {
        const next = { ...(definition as Record<string, unknown>) };
        next.timeZone = trimmed(next.timeZone);
        if (Array.isArray(next.triggers)) {
            next.triggers = next.triggers.map((node) => {
                const kind = (node as { kind?: unknown } | null)?.kind;
                // A change's from/to are states, not times.
                return normalizeNode(node, kind === "time");
            });
        }
        const conditions = next.conditions as { groups?: unknown } | undefined;
        if (conditions && typeof conditions === "object" && Array.isArray(conditions.groups)) {
            next.conditions = {
                ...conditions,
                groups: conditions.groups.map((group) =>
                    group &&
                    typeof group === "object" &&
                    Array.isArray((group as { items?: unknown }).items)
                        ? {
                              ...(group as Record<string, unknown>),
                              items: (group as { items: unknown[] }).items.map((node) =>
                                  normalizeNode(
                                      node,
                                      (node as { kind?: unknown } | null)?.kind === "time"
                                  )
                              )
                          }
                        : group
                )
            };
        }
        if (Array.isArray(next.actions))
            next.actions = next.actions.map((node) => normalizeNode(node, false));
        value.definition = next;
    }
    return value;
}

// --- checks against the devices of the place ---------------------------------

/** One complaint, with where in the input it belongs. */
export interface AutomationIssue {
    readonly path: readonly (string | number)[];
    readonly message: string;
}

/** What the device checks need to know about a device. */
export type AutomationDevice = Pick<DeviceView, "id" | "kind" | "name" | "controllable"> & {
    /** The room it is in, which a block naming a room or a floor reads. */
    readonly roomId?: string | null;
    /** The labels it carries, which a block naming a label reads. */
    readonly labelIds?: readonly string[];
    /** What an air conditioner accepts, where it is known. */
    readonly climate?: kinds.ClimateSettings | null;
    /** What a purifier accepts, where it is known. */
    readonly air?: kinds.AirSettings | null;
    /** A switch's or socket's settings, where it reports them. */
    readonly switchSettings?: kinds.SwitchSettings | null;
};

/**
 * What the schema cannot know: whether the devices named are here, and whether
 * each can do what it is asked. The editor runs it on the devices it drew, the
 * server on the devices the place has - so a device removed while the editor was
 * open is caught at the save.
 */
export function deviceIssues(
    definition: AutomationDefinition,
    devices: readonly AutomationDevice[],
    context: {
        readonly automationIds: readonly string[];
        readonly selfId: string | null;
        /** The place's rooms, which a room or a floor is checked against.
         *  Absent leaves rooms and floors unchecked. */
        readonly rooms?: TargetScope["rooms"];
        /** The place's floors, which a floor is checked against; absent reads a
         *  floor as there only while a room is on it. */
        readonly floors?: readonly { readonly id: string }[];
        /** The place's labels, which a label is checked against. Absent leaves
         *  labels unchecked. */
        readonly labels?: readonly { readonly id: string }[];
    }
): AutomationIssue[] {
    const byId = new Map(devices.map((device) => [device.id, device]));
    const issues: AutomationIssue[] = [];

    /** The devices of a block that are its own to check: the ones it names. A
     *  block naming a room keeps its first device only for older builds. */
    const named = (block: TargetBlock): string[] =>
        placeTargets(block).length > 0
            ? (block.targets ?? []).filter((ref) => ref.kind === "device").map((ref) => ref.id)
            : deviceTargets(block);
    /** Whether a room, floor or label a block names is still at the place.
     *  Undefined is not known from here. */
    const knownArea = (ref: { kind: string; id: string }): boolean | undefined => {
        const rooms = context.rooms;
        if (ref.kind === "place") return true;
        if (ref.kind === "label") return context.labels?.some((label) => label.id === ref.id);
        if (!rooms) return undefined;
        if (ref.kind === "room") return rooms.some((room) => room.id === ref.id);
        return context.floors
            ? context.floors.some((floor) => floor.id === ref.id)
            : rooms.some((room) => room.floorId === ref.id);
    };
    /** An area that is gone, one that holds nothing answering the block, a
     *  left-out thing that is gone, and a block that leaves out all it had. */
    const places = (block: TargetBlock, path: (string | number)[]) => {
        const rooms = context.rooms;
        if (!rooms || !expands(block)) return;
        const scope: TargetScope = { devices, rooms };
        (block.targets ?? []).forEach((ref, index) => {
            if (!(AREA_KINDS as readonly string[]).includes(ref.kind)) return;
            const field = [...path, "targets", index, "id"];
            const known = knownArea(ref);
            if (known === false) {
                issues.push({ path: field, message: "automations.errors.placeGone" });
                return;
            }
            const alone = { ...block, targets: [{ kind: ref.kind, id: ref.id }], exclude: [] };
            if (known && resolvedTargets(alone, scope).length === 0)
                issues.push({ path: field, message: "automations.errors.placeEmpty" });
        });
        (block.exclude ?? []).forEach((ref, index) => {
            const gone = ref.kind === "device" ? !byId.has(ref.id) : knownArea(ref) === false;
            if (!gone) return;
            issues.push({
                path: [...path, "exclude", index, "id"],
                message:
                    ref.kind === "device"
                        ? "automations.errors.deviceGone"
                        : "automations.errors.placeGone"
            });
        });
        const split = targetBreakdown(block, scope);
        if (split.ids.length === 0 && split.excluded.length > 0)
            issues.push({ path: [...path, "exclude"], message: "automations.errors.allExcluded" });
    };

    /** Where a complaint about one device of a block goes: its own field for the
     *  first, its place in the set for the rest. */
    const fieldOf = (
        block: { deviceId: string; targets?: readonly { id: string }[] },
        deviceId: string,
        path: (string | number)[]
    ): (string | number)[] => {
        if (deviceId === block.deviceId) return [...path, "deviceId"];
        const index = (block.targets ?? []).findIndex((ref) => ref.id === deviceId);
        return [...path, "targets", Math.max(0, index), "id"];
    };
    const watchedOne = (
        block: { deviceId: string; targets?: readonly { id: string }[] },
        deviceId: string,
        which: AutomationAttribute,
        path: (string | number)[]
    ) => {
        const device = byId.get(deviceId);
        if (!device) {
            issues.push({
                path: fieldOf(block, deviceId, path),
                message: "automations.errors.deviceGone"
            });
            return;
        }
        if (!allowsAttribute(device.kind, which)) {
            issues.push({ path: [...path, "attribute"], message: "automations.errors.attribute" });
        }
    };
    const watched = (block: TargetBlock, which: AutomationAttribute, path: (string | number)[]) => {
        for (const deviceId of named(block)) watchedOne(block, deviceId, which, path);
        places(block, path);
    };
    const sensor = (block: TargetBlock, path: (string | number)[], measure?: ReadingMeasure) => {
        places(block, path);
        for (const deviceId of named(block)) {
            const device = byId.get(deviceId);
            const field = fieldOf(block, deviceId, path);
            if (!device) issues.push({ path: field, message: "automations.errors.deviceGone" });
            else if (!measures(device.kind)) {
                issues.push({ path: field, message: "automations.errors.notSensor" });
            } else if (measure !== undefined && !measuresFor(device.kind).includes(measure)) {
                // A figure only a purifier has, named on something that is not one.
                issues.push({ path: [...path, "measure"], message: "automations.errors.measure" });
            }
        }
    };

    definition.triggers.forEach((trigger, index) => {
        const at = ["definition", "triggers", index];
        if (trigger.kind === "change" || trigger.kind === "stays") {
            watched(trigger, trigger.attribute, at);
        }
        if (trigger.kind === "threshold") sensor(trigger, at, trigger.measure);
    });
    definition.conditions.groups.forEach((group, index) =>
        group.items.forEach((condition, item) => {
            const at = ["definition", "conditions", "groups", index, "items", item];
            if (condition.kind === "device") watched(condition, condition.attribute, at);
            if (condition.kind === "reading") sensor(condition, at, condition.measure);
        })
    );
    definition.actions.forEach((step, index) => {
        const at = ["definition", "actions", index];
        if (step.kind === "wait") watched(step, step.attribute, at);
        if (step.kind === "device") places(step, at);
        for (const deviceId of step.kind === "device" ? named(step) : []) {
            if (step.kind !== "device") break;
            const device = byId.get(deviceId);
            const field = fieldOf(step, deviceId, at);
            if (!device) {
                issues.push({ path: field, message: "automations.errors.deviceGone" });
            } else if (!device.controllable) {
                issues.push({ path: field, message: "automations.errors.watchOnly" });
            } else if (
                !stepAllowed(
                    device.kind,
                    step.do,
                    // Over a room, each unit is matched by its own modes later.
                    placeTargets(step).length > 0 ? ANY_BACKLIGHT : device.switchSettings
                )
            ) {
                issues.push({ path: [...at, "do"], message: "automations.errors.cannotDo" });
            } else if (settingMissing(step)) {
                issues.push({ path: [...at, "setting"], message: "automations.errors.setting" });
            } else if (step.setting) {
                // Checked against the unit as it was last read: a mode it does
                // not have, a target past its range, or a setting of the other
                // kind's, is refused at the save rather than at seven in the
                // morning. A unit that has not said yet is checked for its kind.
                const target = {
                    kind: device.kind,
                    climate: device.climate ?? null,
                    air: device.air ?? null
                };
                const read = kinds.commandFor(device.kind, step.setting);
                const known = read && (read.kind === "climate" ? target.climate : target.air);
                if (!read || (known && kinds.commandIssue(target, step.setting))) {
                    issues.push({
                        path: [...at, "setting", settingField(step.setting)],
                        message: "automations.errors.setting"
                    });
                }
            }
        }
        if (step.kind === "run") {
            if (step.automationId === context.selfId) {
                issues.push({
                    path: [...at, "automationId"],
                    message: "automations.errors.runSelf"
                });
            } else if (!context.automationIds.includes(step.automationId)) {
                issues.push({
                    path: [...at, "automationId"],
                    message: "automations.errors.automationGone"
                });
            }
        }
    });
    return issues;
}

/** Whether any step acts on a device or a camera, which is what needs the right
 *  to operate them as well as the right to write automations. */
export function actsOnDevices(definition: AutomationDefinition): boolean {
    // Switching a camera's privacy or turning it is controlling it.
    return definition.actions.some(
        (step) => step.kind === "device" || step.kind === "privacy" || step.kind === "move"
    );
}

/** Whether an automation reads what any device is doing - a change, a state
 *  held for a while, a reading, a condition or a wait - which is what makes the
 *  tick ask the devices before it looks. One that only acts at a time of day
 *  costs no call to anybody's account. */
export function readsDevices(definition: AutomationDefinition): boolean {
    return (
        definition.triggers.some((trigger) => "deviceId" in trigger) ||
        definition.conditions.groups.some((group) =>
            group.items.some((item) => "deviceId" in item)
        ) ||
        definition.actions.some((step) => step.kind === "wait")
    );
}

/**
 * The devices an automation reads, or "all" when one of its steps waits - a
 * wait can be on any device, and is answered by reading whatever it names
 * when it gets there. What decides which accounts are read at the watched pace
 * with no screen open (`device-watch.ts`).
 */
export function devicesReadBy(definition: AutomationDefinition): string[] | "all" {
    if (definition.actions.some((step) => step.kind === "wait")) return "all";
    // A room is whatever is in it when it is read, which the watch cannot know.
    if (namesPlaces(definition)) return "all";
    const ids = new Set<string>();
    for (const trigger of definition.triggers) if ("deviceId" in trigger) ids.add(trigger.deviceId);
    for (const group of definition.conditions.groups) {
        for (const item of group.items) if ("deviceId" in item) ids.add(item.deviceId);
    }
    return [...ids];
}

// --- building blocks ---------------------------------------------------------

/** A short random id for a node, unique within one automation. */
export const nodeIdOf = automationNodeId;

/** A trigger of a kind, with blanks where somebody has to choose. */
export function blankTrigger(kind: TriggerKind): Trigger {
    const id = nodeIdOf();
    switch (kind) {
        case "time":
            return { id, kind, at: "08:00", days: [...WEEKDAYS] };
        case "interval":
            return { id, kind, minutes: 15 };
        case "change":
            return { id, kind, deviceId: "", attribute: "state", from: "", to: "" };
        case "stays":
            return { id, kind, deviceId: "", attribute: "state", is: "", minutes: 30 };
        case "threshold":
            return { id, kind, deviceId: "", direction: "above", value: Number.NaN };
        case "manual":
            return { id, kind };
        case "sun":
            return { id, kind, event: "sunset" };
    }
}

export function blankCondition(kind: ConditionKind): Condition {
    const id = nodeIdOf();
    switch (kind) {
        case "device":
            return { id, kind, deviceId: "", attribute: "state", is: "", negate: false };
        case "reading":
            return { id, kind, deviceId: "", op: "gt", value: Number.NaN };
        case "time":
            return { id, kind, from: "22:00", to: "07:00" };
        case "weekday":
            return { id, kind, days: [1, 2, 3, 4, 5] };
        case "sun":
            // While it is dark: the pair somebody reaches for first.
            return { id, kind, after: { event: "sunset" }, before: { event: "sunrise" } };
        case "triggeredBy":
            return { id, kind, triggerIds: [] };
    }
}

/** What a step that sets something starts as, for this unit: where it is now,
 *  which is a value it is known to accept. */
export function blankSetting(
    action: StepDeviceAction,
    climate: kinds.ClimateSettings | null | undefined,
    air?: { readonly kind: string; readonly settings: kinds.AirSettings | null | undefined }
): StepSetting | undefined {
    if (action === "press") return { action, key: "home" };
    // Empty until one is picked: there is no app every TV has.
    if (action === "launch") return { action, app: "" };
    if (air && kinds.isAirKind(air.kind)) return blankAirSetting(action, air.settings);
    switch (action) {
        case "set-mode":
            return { action, mode: climate?.mode ?? climate?.modes[0] ?? "cool" };
        case "set-temperature":
            return { action, target: climate?.target ?? climate?.min ?? Number.NaN };
        case "set-fan":
            return { action, fan: climate?.fan ?? climate?.fans[0] ?? "auto" };
        case "set-option": {
            const option =
                kinds.CLIMATE_OPTIONS.find((entry) => climate?.options[entry] !== undefined) ??
                "swing";
            return { action, option, on: true };
        }
        case "set-swing": {
            const axis =
                climate?.swings && climate.swings.vertical === undefined
                    ? "horizontal"
                    : "vertical";
            return { action, axis, position: climate?.swings?.[axis] ?? "swing" };
        }
        default:
            return undefined;
    }
}

/** The same for a purifier. */
function blankAirSetting(
    action: StepDeviceAction,
    air: kinds.AirSettings | null | undefined
): StepSetting | undefined {
    switch (action) {
        case "set-mode":
            return { action, mode: air?.mode ?? air?.modes[0] ?? "auto" };
        case "set-fan":
            return { action, speed: air?.speed ?? air?.speeds[0] ?? "speed_1" };
        case "set-humidity":
            return { action, target: air?.humidity?.target ?? air?.humidity?.min ?? Number.NaN };
        case "set-option": {
            const option =
                kinds.AIR_OPTIONS.find((entry) => air?.options[entry] !== undefined) ?? "childLock";
            return { action, option, on: true };
        }
        default:
            return undefined;
    }
}

export function blankStep(kind: StepKind): Step {
    const id = nodeIdOf();
    switch (kind) {
        case "device":
            return { id, kind, deviceId: "", do: "turn-off" };
        case "delay":
            return { id, kind, seconds: 300 };
        case "wait":
            return {
                id,
                kind,
                deviceId: "",
                attribute: "state",
                is: "",
                timeoutMinutes: 10,
                onTimeout: "stop"
            };
        case "notify":
            return { id, kind, message: "" };
        case "run":
            return { id, kind, automationId: "" };
        case "privacy":
            return { id, kind, target: "", on: true };
        case "move":
            return { id, kind, cameraId: "", preset: "" };
    }
}

/** A block with its set dropped: pointed at another device, it starts over. */
function single<T extends object>(block: T): T {
    if (!("targets" in block)) return block;
    const { targets: _was, ...rest } = block as T & { targets?: unknown };
    // An area stays, with what it keeps and leaves out: it is read again for
    // whatever the new device asks.
    const places = placeTargets(block as { targets?: { kind: string; id: string }[] });
    if (places.length > 0) return { ...rest, targets: places } as T;
    const {
        only: _only,
        exclude: _exclude,
        ...bare
    } = rest as typeof rest & {
        only?: unknown;
        exclude?: unknown;
    };
    return bare as unknown as T;
}

/** A trigger pointed at `device`, with what it looks at reset to what that device has. */
export function triggerOn(given: Trigger, device: DeviceView): Trigger {
    const trigger = single(given);
    if (trigger.kind === "change" || trigger.kind === "stays") {
        const attribute = attributesFor(device.kind)[0] ?? "state";
        return trigger.kind === "change"
            ? { ...trigger, deviceId: device.id, attribute, from: "", to: "" }
            : { ...trigger, deviceId: device.id, attribute, is: "" };
    }
    if (trigger.kind === "threshold") {
        const { measure: _was, ...rest } = trigger;
        const measure = measuresFor(device.kind)[0];
        return { ...rest, deviceId: device.id, ...(measure ? { measure } : {}) };
    }
    return trigger;
}

/** The same for a condition. */
export function conditionOn(given: Condition, device: DeviceView): Condition {
    const condition = single(given);
    if (condition.kind === "device") {
        const attribute = attributesFor(device.kind)[0] ?? "state";
        return { ...condition, deviceId: device.id, attribute, is: "" };
    }
    if (condition.kind === "reading") {
        const { measure: _was, ...rest } = condition;
        const measure = measuresFor(device.kind)[0];
        return { ...rest, deviceId: device.id, ...(measure ? { measure } : {}) };
    }
    return condition;
}

/** The same for a step: an action the device does not offer becomes its first one. */
export function stepOn(given: Step, device: DeviceView): Step {
    const step = single(given);
    if (step.kind === "device") {
        const offered = stepActionsFor(device.kind, device.switchSettings);
        // A mirror stays a mirror: it is the one thing the list never offers.
        const action =
            step.do === MIRROR || offered.includes(step.do) ? step.do : (offered[0] ?? step.do);
        return {
            ...step,
            deviceId: device.id,
            do: action,
            setting: blankSetting(action, device.climate, {
                kind: device.kind,
                settings: device.air
            })
        };
    }
    if (step.kind === "wait") {
        const attribute = attributesFor(device.kind)[0] ?? "state";
        return { ...step, deviceId: device.id, attribute, is: "" };
    }
    return step;
}

export function blankDefinition(timeZone: string): AutomationDefinition {
    return {
        timeZone,
        triggers: [],
        conditions: { match: "all", groups: [] },
        actions: []
    };
}

/** The zone a new automation's times are read in: the reader's own, since
 *  "07:00" means seven where the person writing it is. A preference of "auto"
 *  is this browser's clock, asked here rather than stored as "auto". */
export function readerZone(chosen: string): string {
    if (chosen && chosen !== "auto") return chosen;
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
        return "UTC";
    }
}

// --- templates ---------------------------------------------------------------

export const TEMPLATES = ["autoOff", "schedule", "follow", "mirror"] as const;
export type TemplateId = (typeof TEMPLATES)[number];

/** Where a device that can be left "on" is left, and what puts it back: a
 *  light left on is switched off, a door left unlocked is locked. */
export function autoOffPlan(kind: string): { is: kinds.DeviceState; do: DeviceAction } | null {
    const which = kinds.deviceKind(kind);
    if (
        which === "switch" ||
        which === "outlet" ||
        which === "light" ||
        which === "climate" ||
        kinds.isAirKind(which)
    )
        return { is: "on", do: "turn-off" };
    if (which === "lock") return { is: "unlocked", do: "lock" };
    return null;
}

/** "Turn off after X minutes on": the thing somebody asked for in so many words,
 *  as one trigger and one step. */
export function autoOffDefinition(
    device: Pick<DeviceView, "id" | "kind">,
    minutes: number,
    timeZone: string
): AutomationDefinition | null {
    const plan = autoOffPlan(device.kind);
    if (!plan) return null;
    return {
        timeZone,
        triggers: [
            {
                id: nodeIdOf(),
                kind: "stays",
                deviceId: device.id,
                attribute: "state",
                is: plan.is,
                minutes
            }
        ],
        conditions: { match: "all", groups: [] },
        actions: [{ id: nodeIdOf(), kind: "device", deviceId: device.id, do: plan.do }]
    };
}

/** A temperature an auto-off can watch: a device and, for a purifier, which of
 *  its figures. */
export interface TemperatureSource {
    readonly deviceId: string;
    readonly name: string;
    readonly measure?: "temperature";
}

/**
 * The temperatures in reach, the device's own first: the room temperature an
 * air conditioner reads, a purifier's, and a sensor whose reading is a
 * temperature (its unit is degrees). Pure.
 */
export function temperatureSources(
    device: Pick<DeviceView, "id" | "kind" | "name" | "reading">,
    others: readonly Pick<DeviceView, "id" | "kind" | "name" | "reading">[]
): TemperatureSource[] {
    const found: TemperatureSource[] = [];
    const seen = new Set<string>();
    for (const one of [device, ...others]) {
        if (seen.has(one.id)) continue;
        seen.add(one.id);
        const which = kinds.deviceKind(one.kind);
        if (which === "climate") found.push({ deviceId: one.id, name: one.name });
        else if (kinds.isAirKind(which)) found.push({ deviceId: one.id, name: one.name, measure: "temperature" });
        else if (
            which === "sensor" &&
            /°|^\s*(c|f|celsius|fahrenheit)\s*$/i.test(one.reading?.unit ?? "") &&
            /-?\d/.test(one.reading?.value ?? "")
        )
            found.push({ deviceId: one.id, name: one.name });
    }
    return found;
}

/** "Turn it off when the room reaches 22°": one threshold trigger on the
 *  temperature, one step that turns the device off. A lock has no such plan. */
export function temperatureOffDefinition(
    device: Pick<DeviceView, "id" | "kind">,
    source: { readonly deviceId: string; readonly measure?: "temperature" },
    direction: "above" | "below",
    value: number,
    timeZone: string
): AutomationDefinition | null {
    const plan = autoOffPlan(device.kind);
    if (!plan || plan.do !== "turn-off" || !Number.isFinite(value)) return null;
    return {
        timeZone,
        triggers: [
            {
                id: nodeIdOf(),
                kind: "threshold",
                deviceId: source.deviceId,
                direction,
                value,
                ...(source.measure ? { measure: source.measure } : {})
            }
        ],
        conditions: { match: "all", groups: [] },
        actions: [{ id: nodeIdOf(), kind: "device", deviceId: device.id, do: plan.do }]
    };
}

/** "On at 07:00, off at 23:00": one time, on, a delay of the difference, off. The
 *  delay is stored, so the "off" still happens if Polaris restarts in between. */
export function scheduleDefinition(
    deviceId: string,
    on: string,
    off: string,
    days: readonly number[],
    timeZone: string
): AutomationDefinition {
    return {
        timeZone,
        triggers: [{ id: nodeIdOf(), kind: "time", at: on, days: [...days] }],
        conditions: { match: "all", groups: [] },
        actions: [
            { id: nodeIdOf(), kind: "device", deviceId, do: "turn-on" },
            { id: nodeIdOf(), kind: "delay", seconds: clockGapSeconds(on, off) },
            { id: nodeIdOf(), kind: "device", deviceId, do: "turn-off" }
        ]
    };
}

/** Seconds from one time of day to the next time the other comes round. */
export function clockGapSeconds(from: string, to: string): number {
    const minutes = (value: string) => {
        const [hours, mins] = value.split(":").map(Number);
        return (hours ?? 0) * 60 + (mins ?? 0);
    };
    const gap = (minutes(to) - minutes(from) + 24 * 60) % (24 * 60);
    return (gap === 0 ? 24 * 60 : gap) * 60;
}

/** "When A changes, set B": a change of one device and a step on another. */
export function followDefinition(timeZone: string): AutomationDefinition {
    return {
        timeZone,
        triggers: [blankTrigger("change")],
        conditions: { match: "all", groups: [] },
        actions: [blankStep("device")]
    };
}

/** The most devices one mirror keeps level. */
export const MIRROR_MAX = 6;

/**
 * "Keep these the same": a change of on or off on any of the devices is made on
 * all the others. One trigger and one step over the same set, which is the whole
 * of it - the engine skips a device already where it should be, so the change
 * it just made does not come back round.
 */
export function mirrorDefinition(
    deviceIds: readonly string[],
    timeZone: string
): AutomationDefinition {
    const ids = [...new Set(deviceIds.filter((id) => id.length > 0))].slice(0, MIRROR_MAX);
    const set = (id: string) => withTargets({ deviceId: id }, ids);
    return {
        timeZone,
        triggers: [
            {
                id: nodeIdOf(),
                kind: "change",
                ...set(ids[0] ?? ""),
                attribute: "state",
                from: "",
                to: ""
            }
        ],
        conditions: { match: "all", groups: [] },
        actions: [{ id: nodeIdOf(), kind: "device", ...set(ids[0] ?? ""), do: MIRROR }]
    };
}

/** Whether an automation is a mirror: it keeps devices level rather than
 *  reacting to them, so it is the one kind that may call itself. */
export function isMirror(definition: Pick<AutomationDefinition, "actions">): boolean {
    return definition.actions.some((step) => step.kind === "device" && step.do === MIRROR);
}

// --- runs as a screen reads them ----------------------------------------------

export const RUN_STATUSES = [
    "queued",
    "waiting",
    "running",
    "succeeded",
    "failed",
    "skipped",
    "stopped",
    "refused",
    "limited"
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** What made a run fire, as stored beside it. */
export interface RunCause {
    readonly kind: TriggerKind | "automation";
    readonly triggerId?: string;
    readonly deviceId?: string;
    readonly attribute?: AutomationAttribute;
    /** Which of a purifier's figures crossed, for a threshold on one. */
    readonly measure?: ReadingMeasure;
    readonly from?: string;
    readonly to?: string;
    readonly minutes?: number;
    readonly value?: string;
    /** The automation that started this one, for a run started by a step. */
    readonly byAutomationId?: string;
    readonly byName?: string;
    /** Who pressed Run now. */
    readonly byUser?: string;
    /** Which sun event, for a sun trigger. */
    readonly event?: string;
    readonly at: string;
}

export const STEP_OUTCOMES = ["ok", "failed", "refused", "timedOut", "waiting", "skipped"] as const;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];

/** One step reached in one run. `code` is a key under `automations.notes`;
 *  `said` is a refusal Places wrote, in English, for `placesRefusalText`. */
export interface StepLog {
    readonly stepId: string;
    readonly kind: StepKind | "conditions";
    readonly outcome: StepOutcome;
    readonly code?: string;
    readonly said?: string;
    readonly at: string;
}

export interface RunView {
    readonly id: string;
    readonly automationId: string;
    readonly status: RunStatus;
    readonly cause: RunCause;
    readonly steps: readonly StepLog[];
    readonly reason: string | null;
    readonly startedAt: string;
    readonly finishedAt: string | null;
    readonly dueAt: string | null;
}

export interface AutomationView {
    readonly id: string;
    readonly placeId: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly ownerName: string;
    readonly definition: AutomationDefinition;
    readonly lastRunAt: string | null;
    readonly lastStatus: RunStatus | null;
    readonly updatedAt: string;
    /** The automation it became on the central engine, once moved; its screen is there. */
    readonly movedTo?: string | null;
}

/** The automations list, narrowed to Places' and - given one - to one place. */
export function placesAutomationsHref(placeId?: string | null): string {
    // "home" is Places' app id, the origin its automations carry centrally.
    return automationsListHref("home", placeId);
}

/** A new automation, at a place when the screen it was started from names one. */
export function newAutomationHref(placeId?: string | null, template?: string): string {
    const query = new URLSearchParams();
    if (template) query.set("template", template);
    if (placeId) query.set("place", placeId);
    const rest = query.toString();
    return `/places/devices/automations/new${rest ? `?${rest}` : ""}`;
}

/** Where an automation's screen is: the central one once it moved, else here. */
export function automationHref(
    automation: { readonly id: string; readonly movedTo?: string | null },
    tab?: "runs"
): string {
    if (automation.movedTo) {
        return tab === "runs"
            ? `/automations/runs?automation=${automation.movedTo}`
            : `/automations/${automation.movedTo}`;
    }
    return `/places/devices/automations/${automation.id}${tab === "runs" ? "?tab=runs" : ""}`;
}

export function runStatus(value: string | null | undefined): RunStatus | null {
    return value && (RUN_STATUSES as readonly string[]).includes(value)
        ? (value as RunStatus)
        : null;
}

/** Whether a run has finished, one way or another. */
export function runFinished(status: RunStatus): boolean {
    return status !== "queued" && status !== "waiting" && status !== "running";
}
