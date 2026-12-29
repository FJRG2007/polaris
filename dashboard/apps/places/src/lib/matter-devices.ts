/**
 * What a paired Matter device is and how it is set, read from the attributes
 * the bridge hands over.
 *
 * The bridge returns a node's attributes as `<endpoint>/<cluster>/<attribute>`
 * keys (the Matter server's own form), cut to the clusters read here:
 * Descriptor 0x1D, Basic Information 0x28 (root only), Power Source 0x2F,
 * On/Off 0x06, Level Control 0x08, Color Control 0x300, Switch 0x3B, Bridged
 * Device Basic Information 0x39, and the sensors' Boolean State 0x45, Smoke CO
 * Alarm 0x5C, Temperature 0x402, Humidity 0x405 and Occupancy 0x406. Every
 * rule below is a function of those, so a light is a light because of the
 * clusters it serves and not because of a name.
 *
 * Pure and client-safe, like `light-kinds`.
 */

import type { DeviceKind } from "./device-kinds";
import {
    kelvinToMireds,
    miredsToKelvin,
    percentOf,
    scaleOf,
    type LightCommand,
    type LightSettings
} from "./light-kinds";

export const CLUSTER = {
    descriptor: 0x1d,
    basic: 0x28,
    powerSource: 0x2f,
    onOff: 0x06,
    level: 0x08,
    color: 0x300,
    switch: 0x3b,
    bridged: 0x39,
    boolean: 0x45,
    smokeCo: 0x5c,
    temperature: 0x402,
    humidity: 0x405,
    occupancy: 0x406
} as const;

/** What the bridge returns for one node. */
export type MatterAttributes = Readonly<Record<string, unknown>>;

export interface MatterEndpoint {
    readonly id: number;
    readonly deviceTypes: readonly number[];
    /** The clusters this endpoint serves, among the ones read here. */
    readonly clusters: ReadonlySet<number>;
}

/** One value, or undefined. */
export function attribute(
    attributes: MatterAttributes,
    endpoint: number,
    cluster: number,
    id: number
): unknown {
    return attributes[`${endpoint}/${cluster}/${id}`];
}

function numberOf(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function textOf(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** A device type list as the server writes it: `{ "0": type, "1": revision }`,
 *  or named fields. Anything else is no type. */
function deviceTypesOf(value: unknown): number[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
        const record = entry as Record<string, unknown> | null;
        const type = numberOf(record?.["0"] ?? record?.deviceType);
        return type === null ? [] : [type];
    });
}

/** The endpoints a node serves, in order, root (0) left out. */
export function endpointsOf(attributes: MatterAttributes): MatterEndpoint[] {
    const clusters = new Map<number, Set<number>>();
    for (const path of Object.keys(attributes)) {
        const [endpoint, cluster] = path.split("/").map(Number);
        if (endpoint === undefined || cluster === undefined) continue;
        if (!Number.isInteger(endpoint) || !Number.isInteger(cluster)) continue;
        const known = clusters.get(endpoint) ?? new Set<number>();
        known.add(cluster);
        clusters.set(endpoint, known);
    }
    return [...clusters.entries()]
        .filter(([id]) => id !== 0)
        .sort(([a], [b]) => a - b)
        .map(([id, served]) => ({
            id,
            deviceTypes: deviceTypesOf(attribute(attributes, id, CLUSTER.descriptor, 0)),
            clusters: served
        }));
}

/** The Matter device types that mean a lamp, and a plug. */
const LIGHT_TYPES = new Set([0x100, 0x101, 0x10c, 0x10d]);
const PLUG_TYPES = new Set([0x10a, 0x10b]);

/**
 * What an endpoint is in Polaris's words, or null for one that is none of them
 * (a bridge's own endpoint, a measurement Polaris does not read here).
 *
 * The device type says which of a light and a plug it is; the clusters decide
 * the rest. A Switch cluster is a remote's button whatever else is on the
 * endpoint, and a load with On/Off and no lighting type is a switch.
 */
export function endpointKind(endpoint: MatterEndpoint): DeviceKind | null {
    if (endpoint.clusters.has(CLUSTER.switch)) return "remote";
    if (!endpoint.clusters.has(CLUSTER.onOff)) {
        return SENSOR_CLUSTERS.some((cluster) => endpoint.clusters.has(cluster)) ? "sensor" : null;
    }
    if (endpoint.deviceTypes.some((type) => PLUG_TYPES.has(type))) return "outlet";
    if (
        endpoint.deviceTypes.some((type) => LIGHT_TYPES.has(type)) ||
        endpoint.clusters.has(CLUSTER.color)
    ) {
        return "light";
    }
    return "switch";
}

/** On or off as the endpoint's On/Off cluster says it. */
export function stateOf(attributes: MatterAttributes, endpoint: number): "on" | "off" | "unknown" {
    const on = attribute(attributes, endpoint, CLUSTER.onOff, 0);
    return on === true ? "on" : on === false ? "off" : "unknown";
}

// --- sensors ----------------------------------------------------------------

/** The clusters that make an endpoint a sensor, the one that decides first. */
const SENSOR_CLUSTERS = [
    CLUSTER.smokeCo,
    CLUSTER.boolean,
    CLUSTER.occupancy,
    CLUSTER.temperature,
    CLUSTER.humidity
] as const;

/** Device types that say what a Boolean State means. */
const CONTACT_TYPE = 0x15;
const WATER_TYPES = new Set([0x43, 0x44]);

export interface MatterReading {
    /** What the endpoint measures, for telling its rows apart by name. */
    readonly what: string;
    /** Null where it is not read. */
    readonly value: string | null;
    readonly unit: string;
}

/** What a sensor endpoint reads, in the words the rows use, or null for an
 *  endpoint that is not a sensor. */
export function sensorOf(
    attributes: MatterAttributes,
    endpoint: MatterEndpoint
): MatterReading | null {
    const cluster = SENSOR_CLUSTERS.find((each) => endpoint.clusters.has(each));
    if (cluster === undefined) return null;
    const read = (id: number) => attribute(attributes, endpoint.id, cluster, id);
    switch (cluster) {
        case CLUSTER.smokeCo: {
            // Smoke and CO state: 0 normal, 1 warning, 2 critical.
            const smoke = numberOf(read(1));
            const co = numberOf(read(2));
            const value = smoke
                ? "Smoke"
                : co
                  ? "Carbon monoxide"
                  : smoke === null && co === null
                    ? null
                    : "Clear";
            return { what: "Smoke", value, unit: "" };
        }
        case CLUSTER.boolean: {
            const state = read(0);
            const [what, on, off] = endpoint.deviceTypes.includes(CONTACT_TYPE)
                ? // True is the two halves touching: closed.
                  ["Contact", "Closed", "Open"]
                : endpoint.deviceTypes.some((type) => WATER_TYPES.has(type))
                  ? ["Water", "Wet", "Dry"]
                  : ["Alert", "Problem", "Fine"];
            const value = typeof state === "boolean" ? (state ? on! : off!) : null;
            return { what: what!, value, unit: "" };
        }
        case CLUSTER.occupancy: {
            const bits = numberOf(read(0));
            const value = bits === null ? null : bits & 1 ? "Somebody there" : "Empty";
            return { what: "Occupancy", value, unit: "" };
        }
        default: {
            // Both are sent in hundredths.
            const raw = numberOf(read(0));
            const value = raw === null ? null : String(Math.round(raw / 10) / 10);
            return cluster === CLUSTER.temperature
                ? { what: "Temperature", value, unit: "°C" }
                : { what: "Humidity", value, unit: "%" };
        }
    }
}

/** What a hub says about one of the devices it brings along. */
export function bridgedOf(
    attributes: MatterAttributes,
    endpoint: number
): { name: string | null; model: string | null; reachable: boolean; bridged: boolean } {
    const read = (id: number) => attribute(attributes, endpoint, CLUSTER.bridged, id);
    return {
        name: textOf(read(5)),
        model: textOf(read(3)),
        reachable: read(0x11) !== false,
        bridged: read(0x11) !== undefined
    };
}

/** A sensor's own battery: its endpoint's, else the node's where the node is
 *  one device rather than a hub (whose battery is not the sensor's). A smoke
 *  alarm's own warning counts as critical. */
export function sensorBatteryOf(
    attributes: MatterAttributes,
    endpoint: number
): { percent: number | null; critical: boolean } {
    const half = numberOf(attribute(attributes, endpoint, CLUSTER.powerSource, 0x0c));
    const level = numberOf(attribute(attributes, endpoint, CLUSTER.powerSource, 0x0e));
    const warned = Boolean(numberOf(attribute(attributes, endpoint, CLUSTER.smokeCo, 3)));
    if (half === null && level === null) {
        const whole = bridgedOf(attributes, endpoint).bridged
            ? { percent: null, critical: false }
            : batteryOf(attributes);
        return { percent: whole.percent, critical: whole.critical || warned };
    }
    return {
        percent: half === null ? null : Math.min(100, Math.max(0, Math.round(half / 2))),
        critical: level === 2 || warned
    };
}

// --- lights -----------------------------------------------------------------

/** Color Control's feature bits: hue and saturation, color temperature. */
const FEATURE_HUE_SATURATION = 1 << 0;
const FEATURE_COLOR_TEMPERATURE = 1 << 4;

/** Level 0..254 on the wire, never 0 for a lit light. */
const LEVEL_SCALE = 254;

/**
 * How bright, warm and colored a light is and what it accepts. Null for one
 * that only switches. A value that is not read yet is null, not a guess.
 */
export function lightSettingsOf(
    attributes: MatterAttributes,
    endpoint: number
): LightSettings | null {
    const lit = stateOf(attributes, endpoint) === "on";
    const level = numberOf(attribute(attributes, endpoint, CLUSTER.level, 0));
    const hasLevel = attribute(attributes, endpoint, CLUSTER.level, 0) !== undefined;
    const features = numberOf(attribute(attributes, endpoint, CLUSTER.color, 0xfffc)) ?? 0;
    const mireds = numberOf(attribute(attributes, endpoint, CLUSTER.color, 7));
    const coolest = numberOf(attribute(attributes, endpoint, CLUSTER.color, 0x400b));
    const warmest = numberOf(attribute(attributes, endpoint, CLUSTER.color, 0x400c));
    const hue = numberOf(attribute(attributes, endpoint, CLUSTER.color, 0));
    const saturation = numberOf(attribute(attributes, endpoint, CLUSTER.color, 1));

    const temperature =
        features & FEATURE_COLOR_TEMPERATURE && coolest && warmest && coolest < warmest
            ? {
                  kelvin: lit && mireds ? miredsToKelvin(mireds) : null,
                  min: miredsToKelvin(warmest),
                  max: miredsToKelvin(coolest)
              }
            : null;
    const color =
        features & FEATURE_HUE_SATURATION
            ? {
                  hue: lit && hue !== null ? Math.round((hue / 254) * 360) : null,
                  saturation:
                      lit && saturation !== null ? Math.round((saturation / 254) * 100) : null
              }
            : null;
    const brightness = hasLevel
        ? { level: lit && level !== null ? percentOf(level, LEVEL_SCALE) : null }
        : null;
    if (!brightness && !temperature && !color) return null;
    return { brightness, temperature, color };
}

/** Color Control commands carry these two, as the spec's transition fields:
 *  immediately, and not held back by the light's own "execute if off". */
const NO_TRANSITION = { transitionTime: 0, optionsMask: 0, optionsOverride: 0 } as const;

/** One cluster command to send the bridge. */
export interface MatterCommand {
    readonly cluster: number;
    readonly command: string;
    readonly payload: Readonly<Record<string, number>>;
}

/** On or off. */
export function onOffCommand(on: boolean): MatterCommand {
    return { cluster: CLUSTER.onOff, command: on ? "On" : "Off", payload: {} };
}

/** A light command as the cluster command that does it. A level goes through
 *  `MoveToLevelWithOnOff`, which also switches the light on; a color or a white
 *  is ignored by a light that is off, so the driver sends `On` before it. */
export function lightCommand(command: LightCommand): MatterCommand {
    switch (command.action) {
        case "set-brightness":
            return {
                cluster: CLUSTER.level,
                command: "MoveToLevelWithOnOff",
                payload: { level: scaleOf(command.level, LEVEL_SCALE), ...NO_TRANSITION }
            };
        case "set-color-temp":
            return {
                cluster: CLUSTER.color,
                command: "MoveToColorTemperature",
                payload: {
                    colorTemperatureMireds: kelvinToMireds(command.kelvin),
                    ...NO_TRANSITION
                }
            };
        case "set-color":
            return {
                cluster: CLUSTER.color,
                command: "MoveToHueAndSaturation",
                payload: {
                    hue: Math.min(254, Math.round((command.hue / 360) * 254)),
                    saturation: Math.min(254, Math.round((command.saturation / 100) * 254)),
                    ...NO_TRANSITION
                }
            };
    }
}

// --- remotes ------------------------------------------------------------------

/** Switch feature bits: a momentary switch, long press, multi-press. */
const SWITCH_LONG_PRESS = 1 << 3;
const SWITCH_MULTI_PRESS = 1 << 4;

export interface MatterButton {
    readonly endpointId: number;
    /** 1, 2, 3... in endpoint order: what the person calls it. */
    readonly number: number;
    readonly longPress: boolean;
    readonly multiPress: boolean;
}

/** The buttons a node has, one per Switch endpoint. */
export function buttonsOf(attributes: MatterAttributes): MatterButton[] {
    return endpointsOf(attributes)
        .filter((endpoint) => endpoint.clusters.has(CLUSTER.switch))
        .map((endpoint, index) => {
            const features =
                numberOf(attribute(attributes, endpoint.id, CLUSTER.switch, 0xfffc)) ?? 0;
            return {
                endpointId: endpoint.id,
                number: index + 1,
                longPress: (features & SWITCH_LONG_PRESS) !== 0,
                multiPress: (features & SWITCH_MULTI_PRESS) !== 0
            };
        });
}

/** One press as the bridge buffers it. */
export interface MatterPress {
    /** The device's own event counter: one per press, which is what makes
     *  reading the buffer again harmless. */
    readonly number: number;
    readonly endpointId: number;
    /** 1 initial press, 2 long press, 6 multi-press complete. */
    readonly event: number;
    readonly count: number;
    /** Epoch milliseconds, as the bridge saw it. */
    readonly at: number;
}

export const PRESS_KINDS = ["short", "double", "triple", "long"] as const;
export type PressKind = (typeof PRESS_KINDS)[number];

/**
 * The word for a press, `button-<n>-<how>`, or null for one that is not a
 * press of its own: a button that counts multiple presses reports its initial
 * press too, and that is only the start of a double.
 */
export function pressWord(buttons: readonly MatterButton[], press: MatterPress): string | null {
    const button = buttons.find((entry) => entry.endpointId === press.endpointId);
    if (!button) return null;
    let how: PressKind | null = null;
    if (press.event === 2) how = "long";
    else if (press.event === 6)
        how = press.count >= 3 ? "triple" : press.count === 2 ? "double" : "short";
    else if (press.event === 1 && !button.multiPress) how = "short";
    return how ? `button-${button.number}-${how}` : null;
}

/** A press word read back: which button, and how it was pressed. */
export function parsePressWord(word: string): { button: number; how: PressKind } | null {
    const match = /^button-(\d{1,2})-([a-z]+)$/.exec(word);
    const how = match?.[2] as PressKind | undefined;
    if (!match || !how || !PRESS_KINDS.includes(how)) return null;
    return { button: Number(match[1]), how };
}

// --- the node itself -------------------------------------------------------------

export interface MatterIdentity {
    readonly name: string | null;
    readonly model: string | null;
    readonly vendor: string | null;
    readonly firmware: string | null;
}

/** What the root endpoint says the node is. */
export function identityOf(attributes: MatterAttributes): MatterIdentity {
    return {
        name: textOf(attribute(attributes, 0, CLUSTER.basic, 5)),
        model: textOf(attribute(attributes, 0, CLUSTER.basic, 3)),
        vendor: textOf(attribute(attributes, 0, CLUSTER.basic, 1)),
        firmware: textOf(attribute(attributes, 0, CLUSTER.basic, 10))
    };
}

/** The battery a node reports, from the first Power Source that has one:
 *  percent (the wire counts half-percent) and whether it says critical. */
export function batteryOf(attributes: MatterAttributes): {
    percent: number | null;
    critical: boolean;
} {
    for (const endpoint of endpointsOf(attributes)) {
        if (!endpoint.clusters.has(CLUSTER.powerSource)) continue;
        const half = numberOf(attribute(attributes, endpoint.id, CLUSTER.powerSource, 0x0c));
        const level = numberOf(attribute(attributes, endpoint.id, CLUSTER.powerSource, 0x0e));
        if (half === null && level === null) continue;
        return {
            percent: half === null ? null : Math.min(100, Math.max(0, Math.round(half / 2))),
            critical: level === 2
        };
    }
    return { percent: null, critical: false };
}

/** The id Polaris keeps a node's device under: the node, and the endpoint for a
 *  light, plug or switch (a remote is the node). */
export function externalIdOf(nodeId: number, endpoint: number | null): string {
    return endpoint === null ? String(nodeId) : `${nodeId}:${endpoint}`;
}

/** A device's id moved from one node onto the node the same device was paired
 *  again as, or null for an id that is not that node's. */
export function carryExternalId(id: string, from: number, to: number): string | null {
    const parsed = parseExternalId(id);
    if (!parsed || parsed.nodeId !== from) return null;
    return externalIdOf(to, parsed.endpointId);
}

export function parseExternalId(id: string): { nodeId: number; endpointId: number | null } | null {
    const match = /^(\d{1,20})(?::(\d{1,5}))?$/.exec(id);
    if (!match) return null;
    const nodeId = Number(match[1]);
    if (!Number.isSafeInteger(nodeId)) return null;
    return { nodeId, endpointId: match[2] === undefined ? null : Number(match[2]) };
}
