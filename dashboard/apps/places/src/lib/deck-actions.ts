/**
 * Places on a Stream Deck: switch a device, open or lock a door, set an air
 * conditioner, run a routine, dim a light.
 *
 * Each one is bound to the Places MCP tool an assistant would call for it, so a
 * deck reaches exactly the devices and routines its owner does - a device that
 * was not lent to them, or a routine only the house's managers may start, is
 * refused by the tool exactly as it is on the screen. Nothing here reads or
 * writes a device itself.
 *
 * Server-only.
 */

import { z } from "zod";
import { findLevel, levelChoices, pushChoices, readTarget, type LevelControl } from "./deck-levels";
import { TV_PRESS_MAX } from "./tv-kinds";
import { wordsFor, type Locale, type LocaleWords } from "@polaris/core";
import type { AppHostTypes } from "@polaris/app-host";

type AppDeckAction = AppHostTypes["AppDeckAction"];
type DeckState = ReturnType<NonNullable<AppDeckAction["read"]>["pick"]>;
type DeckPress = NonNullable<DeckState["press"]>;

const OFFLINE: LocaleWords = {
    "en-US": "Offline",
    "es-ES": "Sin conexión"
};

/** What a key says of a device that left its connections or is waiting to be
 *  restored: it takes no press, and the key says why instead of going quiet. */
const GONE: Readonly<Record<"away" | "back", LocaleWords>> = {
    away: { "en-US": "Not here", "es-ES": "No está" },
    back: { "en-US": "Restore it", "es-ES": "Restaurar" }
};

/** The face of a device that cannot be pressed: gone, or offline. Undefined
 *  for one that can. */
function unavailable(
    device: { readonly online: boolean; readonly gone?: "away" | "back" | null },
    locale: Locale
) {
    if (device.gone) return { tone: "bad" as const, detail: wordsFor(GONE[device.gone], locale) };
    if (!device.online) return { tone: "bad" as const, detail: wordsFor(OFFLINE, locale) };
    return undefined;
}

const deviceRows = z.object({
    devices: z.array(
        z
            .object({
                id: z.string(),
                name: z.string(),
                state: z.string().nullish(),
                online: z.boolean(),
                gone: z.enum(["away", "back"]).nullish(),
                operable: z.boolean(),
                actions: z.array(z.string())
            })
            .passthrough()
    )
});

const sceneRows = z.object({
    scenes: z.array(z.object({ id: z.string(), name: z.string(), active: z.boolean() }).passthrough())
});

const routineRows = z.object({
    routines: z.array(z.object({ id: z.string(), name: z.string() }).passthrough())
});

/** The devices that take any of these actions, for a picker. The actions are
 *  the ones `places_devices` lists, by their spoken names: a door's Open
 *  button is `open`, and an opener takes nothing else. */
export function devicesTaking(...actions: readonly string[]) {
    return (structured: unknown) => {
        const parsed = deviceRows.safeParse(structured);
        if (!parsed.success) return [];
        return parsed.data.devices
            .filter((device) => actions.some((action) => device.actions.includes(action)))
            .map((device) => ({ value: device.id, label: device.name }));
    };
}

/** One device's state as a key draws it. */
function deviceState(structured: unknown, locale: Locale) {
    const parsed = deviceRows.safeParse(structured);
    const device = parsed.success ? parsed.data.devices[0] : undefined;
    if (!device) return { tone: "idle" as const };
    const away = unavailable(device, locale);
    if (away) return away;
    const on = device.state === "on" ? true : device.state === "off" ? false : undefined;
    return { tone: on ? ("ok" as const) : ("idle" as const), on };
}

/**
 * A device switched from a key, drawn with its own kind's icon: an air
 * conditioner is not a light bulb. The kind comes with the device's row; a row
 * without one keeps the key's own icon.
 */
export function switchState(structured: unknown, locale: Locale) {
    const state = deviceState(structured, locale);
    const parsed = naturalRows.safeParse(structured);
    const kind = parsed.success ? parsed.data.devices[0]?.kind : undefined;
    const icon = kind ? KIND_ICONS[kind] : undefined;
    return icon ? { ...state, icon } : state;
}

/** What a lock's bolt is, in the reader's language. */
const BOLT: Readonly<Record<"locked" | "unlocked", LocaleWords>> = {
    // The bolt, not the door: "Abierta" read as the door standing open.
    locked: { "en-US": "Locked", "es-ES": "Bloqueada" },
    unlocked: { "en-US": "Unlocked", "es-ES": "Desbloqueada" }
};

/** A lock's state as a key draws it: the bolt, never whether the door is open,
 *  which only a door sensor knows. */
export function lockState(structured: unknown, locale: Locale) {
    const parsed = deviceRows.safeParse(structured);
    const device = parsed.success ? parsed.data.devices[0] : undefined;
    if (!device) return { tone: "idle" as const };
    const away = unavailable(device, locale);
    if (away) return away;
    if (device.state === "locked")
        return { tone: "ok" as const, on: true, detail: wordsFor(BOLT.locked, locale) };
    if (device.state === "unlocked")
        return { tone: "warn" as const, on: false, detail: wordsFor(BOLT.unlocked, locale) };
    return { tone: "idle" as const };
}

const climateRows = z.object({
    devices: z.array(
        z
            .object({
                name: z.string().optional(),
                state: z.string().nullish(),
                online: z.boolean(),
                gone: z.enum(["away", "back"]).nullish(),
                climate: z
                    .object({
                        target: z.number().nullable(),
                        min: z.number(),
                        max: z.number(),
                        step: z.number().positive()
                    })
                    .passthrough()
                    .nullish()
            })
            .passthrough()
    )
});

function climateOf(structured: unknown) {
    const parsed = climateRows.safeParse(structured);
    return parsed.success ? parsed.data.devices[0] : undefined;
}

/** An air conditioner as a key draws it: on or off, and the temperature it is
 *  set to. */
export function climateState(structured: unknown, locale: Locale) {
    const device = climateOf(structured);
    if (!device) return { tone: "idle" as const };
    const away = unavailable(device, locale);
    if (away) return away;
    const on = device.state === "on";
    const target = device.climate?.target;
    const climate = device.climate;
    return {
        tone: on ? ("ok" as const) : ("idle" as const),
        on,
        ...(typeof target === "number" ? { value: `${target}°` } : {}),
        ...(climate
            ? { level: { name: device.name ?? "", value: target ?? null, min: climate.min, max: climate.max, step: climate.step, unit: "°", off: !on } }
            : {})
    };
}

/** A temperature held inside the device's own range, on its own step. */
export function clampTarget(
    value: number,
    climate: { min: number; max: number; step: number } | null | undefined
): number {
    if (!climate) return value;
    const stepped = Math.round(value / climate.step) * climate.step;
    return Number(Math.min(climate.max, Math.max(climate.min, stepped)).toFixed(1));
}

const dialRows = z.object({
    devices: z.array(
        z
            .object({
                name: z.string(),
                state: z.string().nullish(),
                online: z.boolean(),
                gone: z.enum(["away", "back"]).nullish(),
                kind: z.string().nullish(),
                volume: z.object({ level: z.number(), max: z.number().positive(), muted: z.boolean() }).nullish(),
                light: z
                    .object({
                        brightness: z.object({ level: z.number().nullable() }).nullish(),
                        temperature: z.object({ kelvin: z.number().nullable(), min: z.number(), max: z.number() }).nullish()
                    })
                    .nullish(),
                air: z
                    .object({
                        humidity: z.object({ target: z.number().nullable(), min: z.number(), max: z.number(), step: z.number().positive() }).nullish()
                    })
                    .passthrough()
                    .nullish()
            })
            .passthrough()
    )
});

type DialRow = z.infer<typeof dialRows>["devices"][number];
type Level = Omit<NonNullable<DeckState["level"]>, "name" | "off">;

/** The steps a knob takes over a bulb's brightness and warmth. */
const BRIGHTNESS_STEP = 4;
const KELVIN_STEP = 100;

/** A device's state as a dial draws it, with the number `level` picks. */
function dialState(structured: unknown, locale: Locale, level: (device: DialRow) => Level | null): DeckState {
    const parsed = dialRows.safeParse(structured);
    const device = parsed.success ? parsed.data.devices[0] : undefined;
    if (!device) return { tone: "idle" };
    const away = unavailable(device, locale);
    if (away) return away;
    const on = device.state === "on" ? true : device.state === "off" ? false : undefined;
    const read = level(device);
    const off = on === false || device.volume?.muted === true;
    return {
        tone: on ? "ok" : "idle",
        on,
        ...(read
            ? {
                  ...(read.value === null ? {} : { value: `${read.value}${read.unit}` }),
                  level: { ...read, name: device.name, off }
              }
            : {})
    };
}

function brightnessState(structured: unknown, locale: Locale): DeckState {
    return dialState(structured, locale, (device) =>
        device.light?.brightness
            ? { value: device.light.brightness.level, min: 1, max: 100, step: BRIGHTNESS_STEP, unit: "%" }
            : null
    );
}

/** What a knob push sends a device that is on or off: the other one. */
function pushed(options: Record<string, unknown>, on: boolean | undefined) {
    return { deviceId: options.deviceId, action: on ? "turn-off" : "turn-on" };
}

/** The devices whose row has what `has` reads, for a dial's picker. */
function devicesWith(has: (device: DialRow) => unknown) {
    return (structured: unknown) => {
        const parsed = dialRows.safeParse(structured);
        if (!parsed.success) return [];
        return parsed.data.devices
            .filter((device) => has(device))
            .map((device) => ({ value: (device as DialRow & { id: string }).id, label: device.name }));
    };
}

const dialField = (has: (device: DialRow) => unknown) => ({
    name: "deviceId",
    type: "choice" as const,
    label: { "en-US": "Device", "es-ES": "Dispositivo" },
    required: true,
    choices: { tool: "places_devices", input: {}, pick: devicesWith(has) }
});

const dialOptions = z.object({ deviceId: z.string().uuid(), level: z.number().min(0).max(20000).default(0) });

const readStored = { tool: "places_devices", input: (options: Record<string, unknown>) => ({ deviceId: options.deviceId, stored: true }) };

/** The group a dial holds, as a state with its brightness. */
function groupLevelState(structured: unknown, locale: Locale, options?: Record<string, unknown>): DeckState {
    const state = groupState(structured, locale, options);
    const parsed = z
        .object({
            groups: z.array(
                z
                    .object({
                        id: z.string(),
                        name: z.string(),
                        state: z.string(),
                        light: z.object({ brightness: z.object({ level: z.number().nullable() }).nullish() }).nullish()
                    })
                    .passthrough()
            )
        })
        .safeParse(structured);
    const group = parsed.success ? parsed.data.groups.find((each) => each.id === options?.group) : undefined;
    if (!group?.light?.brightness || state.tone === "bad") return state;
    const level = group.light.brightness.level;
    return {
        ...state,
        ...(level === null ? {} : { value: `${level}%` }),
        level: { name: group.name, value: level, min: 1, max: 100, step: BRIGHTNESS_STEP, unit: "%", off: group.state === "off" }
    };
}

/** The other numbers a knob can move: a TV's volume, a humidifier's aim, a
 *  bulb's warmth and a light group's brightness. */
function levelDials(): AppDeckAction[] {
    return [
        {
            id: "places.volume",
            kind: "dial",
            area: "places",
            icon: "volume-2",
            label: { "en-US": "TV volume", "es-ES": "Volumen de la tele" },
            scope: "home.control",
            dial: { min: 0, max: 100, step: 1 },
            options: dialOptions,
            fields: [dialField((device) => device.volume && device.kind !== "speaker")],
            // A TV takes no volume number, only its remote's keys: the target
            // is reached by pressing up or down that many times.
            run: {
                tool: "places_device_control",
                input: (options, press) => {
                    if (press.push) return { deviceId: options.deviceId, action: "press", key: "mute", wait: false };
                    const current = press.current?.level?.value;
                    if (typeof current !== "number") return null;
                    const change = Math.round(Number(options.level)) - current;
                    if (change === 0) return null;
                    return {
                        deviceId: options.deviceId,
                        action: "press",
                        key: change > 0 ? "volume_up" : "volume_down",
                        times: Math.min(TV_PRESS_MAX, Math.abs(change))
                    };
                }
            },
            read: {
                ...readStored,
                pick: (structured, locale) =>
                    dialState(structured, locale, (device) =>
                        device.volume ? { value: device.volume.level, min: 0, max: device.volume.max, step: 1, unit: "" } : null
                    )
            }
        },
        {
            id: "places.speaker-volume",
            kind: "dial",
            area: "places",
            icon: "volume-2",
            label: { "en-US": "Speaker volume", "es-ES": "Volumen del altavoz" },
            scope: "home.control",
            dial: { min: 0, max: 100, step: 1 },
            options: dialOptions,
            fields: [dialField((device) => device.volume && device.kind === "speaker")],
            // A speaker or soundbar takes the number itself; a press mutes it or brings the sound back.
            run: {
                tool: "places_device_control",
                input: (options, press) => {
                    const level = press.current?.level;
                    if (press.push)
                        return { deviceId: options.deviceId, action: "set-option", property: "muted", value: level?.off !== true };
                    const max = typeof level?.max === "number" ? level.max : 100;
                    const value = Math.min(max, Math.max(0, Math.round(Number(options.level))));
                    if (value === level?.value) return null;
                    return { deviceId: options.deviceId, action: "set-option", property: "volume", value };
                }
            },
            read: {
                ...readStored,
                pick: (structured, locale) =>
                    dialState(structured, locale, (device) =>
                        device.volume ? { value: device.volume.level, min: 0, max: device.volume.max, step: 1, unit: "" } : null
                    )
            }
        },
        {
            id: "places.humidity",
            kind: "dial",
            area: "places",
            icon: "droplet",
            label: { "en-US": "Target humidity", "es-ES": "Humedad deseada" },
            scope: "home.control",
            dial: { min: 30, max: 80, step: 5 },
            options: dialOptions,
            fields: [dialField((device) => device.air?.humidity)],
            run: {
                tool: "places_device_control",
                input: (options, press) =>
                    press.push
                        ? pushed(options, press.current?.on)
                        : { deviceId: options.deviceId, action: "set-humidity", target: Number(options.level) }
            },
            read: {
                ...readStored,
                pick: (structured, locale) =>
                    dialState(structured, locale, (device) => {
                        const humidity = device.air?.humidity;
                        return humidity
                            ? { value: humidity.target, min: humidity.min, max: humidity.max, step: humidity.step, unit: "%" }
                            : null;
                    })
            }
        },
        {
            id: "places.light-warmth",
            kind: "dial",
            area: "places",
            icon: "sun",
            label: { "en-US": "Light warmth (knob)", "es-ES": "Tono de una luz (rueda)" },
            scope: "home.control",
            dial: { min: 2000, max: 6500, step: KELVIN_STEP },
            options: dialOptions,
            fields: [dialField((device) => device.light?.temperature)],
            run: {
                tool: "places_device_control",
                input: (options, press) =>
                    press.push
                        ? pushed(options, press.current?.on)
                        : { deviceId: options.deviceId, action: "set-color-temp", kelvin: Math.round(Number(options.level)) }
            },
            read: {
                ...readStored,
                pick: (structured, locale) =>
                    dialState(structured, locale, (device) => {
                        const white = device.light?.temperature;
                        return white ? { value: white.kelvin, min: white.min, max: white.max, step: KELVIN_STEP, unit: "" } : null;
                    })
            }
        },
        {
            id: "places.group-brightness",
            kind: "dial",
            area: "places",
            icon: "sun",
            label: { "en-US": "Light group brightness", "es-ES": "Brillo de un grupo de luces" },
            scope: "home.control",
            dial: { min: 1, max: 100, step: BRIGHTNESS_STEP },
            options: z.object({ group: z.string().uuid(), level: z.number().min(1).max(100).default(50) }),
            fields: [
                {
                    name: "group",
                    type: "choice",
                    label: { "en-US": "Light group", "es-ES": "Grupo de luces" },
                    required: true,
                    choices: { tool: "places_light_groups", input: {}, pick: groupChoices }
                }
            ],
            run: {
                tool: "places_light_group_control",
                input: (options, press) =>
                    press.push
                        ? { group: options.group, action: press.current?.level?.off ? "turn-on" : "turn-off" }
                        : { group: options.group, action: "set-brightness", level: Math.round(Number(options.level)) }
            },
            read: { tool: "places_light_groups", input: () => ({}), pick: groupLevelState }
        }
    ];
}

/** What a level's key or knob draws. */
function levelState(structured: unknown, locale: Locale, options?: Record<string, unknown>): DeckState {
    const { device, level } = findLevel(structured, options?.target, locale);
    if (!device) return { tone: "idle" };
    const away = unavailable(device, locale);
    if (away) return away;
    if (!level) return { tone: "idle" };
    const { value, min, max, step, unit, on } = level;
    return {
        tone: on ? "ok" : "idle",
        ...(on === undefined ? {} : { on }),
        ...(value === null ? {} : { value: `${value}${unit}` }),
        level: { name: device.name, value, min, max, step, unit, off: on === false }
    };
}

/** What `places_device_control` is sent for one level, or null for nothing. */
function levelCommand(
    options: Record<string, unknown>,
    read: unknown,
    send: (level: LevelControl) => Record<string, unknown> | null
) {
    const { device, level } = findLevel(read, options.target, "en-US");
    const command = level ? send(level) : null;
    return command ? { deviceId: device!.id, ...command } : null;
}

const targetPattern = z.string().max(100).refine((target) => readTarget(target) !== null);

const targetField = (pick: typeof levelChoices, label: LocaleWords) => ({
    name: "target",
    type: "choice" as const,
    label,
    required: true,
    choices: { tool: "places_devices", input: {}, pick }
});

const readTargetDevice = {
    tool: "places_devices",
    input: (options: Record<string, unknown>) => ({ deviceId: readTarget(options.target)?.deviceId, stored: true })
};

const DEVICE_SETTING: LocaleWords = { "en-US": "Device and setting", "es-ES": "Aparato y ajuste" };

/** Any level of any device (`deck-levels`): on a knob, on a +/- key, and its
 *  push on a key. */
function anyLevel(): AppDeckAction[] {
    return [
        {
            id: "places.level",
            kind: "dial",
            area: "places",
            icon: "gauge",
            label: { "en-US": "Any device level", "es-ES": "Cualquier nivel de un aparato" },
            scope: "home.control",
            dial: { min: 0, max: 100, step: 1 },
            options: z.object({ target: targetPattern, level: z.number().min(-1_000_000).max(1_000_000).default(0) }),
            fields: [targetField(levelChoices, DEVICE_SETTING)],
            run: {
                tool: "places_device_control",
                input: (options, press) =>
                    levelCommand(options, press.read, (level) =>
                        press.push ? level.push() : level.set(Number(options.level))
                    )
            },
            read: { ...readTargetDevice, pick: levelState }
        },
        {
            id: "places.level-step",
            kind: "run",
            area: "places",
            icon: "gauge",
            label: { "en-US": "Step a device level up or down", "es-ES": "Subir o bajar un nivel de un aparato" },
            scope: "home.control",
            options: z.object({ target: targetPattern, change: z.number().int().min(-50).max(50).default(1) }),
            fields: [
                targetField(levelChoices, DEVICE_SETTING),
                {
                    name: "change",
                    type: "number",
                    label: { "en-US": "Steps (+/-)", "es-ES": "Pasos (+/-)" },
                    required: true,
                    min: -50,
                    max: 50
                }
            ],
            run: {
                tool: "places_device_control",
                input: (options, press) =>
                    levelCommand(options, press.read, (level) =>
                        level.value === null ? null : level.set(level.value + Number(options.change) * level.step)
                    )
            },
            read: { ...readTargetDevice, pick: levelState }
        },
        {
            id: "places.level-push",
            kind: "toggle",
            area: "places",
            icon: "power",
            label: { "en-US": "Mute or switch a device", "es-ES": "Silenciar o encender un aparato" },
            scope: "home.control",
            options: z.object({ target: targetPattern }),
            fields: [targetField(pushChoices, { "en-US": "Device", "es-ES": "Dispositivo" })],
            run: {
                tool: "places_device_control",
                input: (options, press) => levelCommand(options, press.read, (level) => level.push(press.on))
            },
            read: { ...readTargetDevice, pick: levelState }
        }
    ];
}

/** The plain commands a device takes with nothing more to say. `dump` - all
 *  the litter out of a litter box - is not one: it is the device's own button
 *  or an assistant's, not something to be bumped on a deck. */
const PLAIN_COMMANDS = [
    "turn-on",
    "turn-off",
    "open",
    "unlock",
    "lock",
    "stop",
    "clean",
    "pause",
    "resume"
] as const;

const COMMAND_WORDS: Readonly<
    Record<(typeof PLAIN_COMMANDS)[number], LocaleWords>
> = {
    "turn-on": { "en-US": "Turn on", "es-ES": "Encender" },
    "turn-off": { "en-US": "Turn off", "es-ES": "Apagar" },
    open: { "en-US": "Open", "es-ES": "Abrir" },
    unlock: { "en-US": "Unlock", "es-ES": "Desbloquear" },
    lock: { "en-US": "Lock", "es-ES": "Bloquear" },
    stop: { "en-US": "Stop", "es-ES": "Parar" },
    clean: { "en-US": "Clean now", "es-ES": "Limpiar ya" },
    pause: { "en-US": "Pause", "es-ES": "Pausar" },
    resume: { "en-US": "Resume", "es-ES": "Reanudar" }
};

const DOOR_COMMANDS = ["open", "unlock", "lock"] as const;

const commandField = (commands: readonly (typeof PLAIN_COMMANDS)[number][]) => ({
    name: "command",
    type: "choice" as const,
    label: { "en-US": "Command", "es-ES": "Orden" },
    required: true,
    fixed: commands.map((value) => ({ value, label: COMMAND_WORDS[value] }))
});

/** Any device that takes a command at all. */
function operableDevices(structured: unknown) {
    const parsed = deviceRows.safeParse(structured);
    if (!parsed.success) return [];
    return parsed.data.devices
        .filter((device) => device.actions.length > 0)
        .map((device) => ({ value: device.id, label: device.name }));
}

const deviceField = (...actions: readonly string[]) => ({
    name: "deviceId",
    type: "choice" as const,
    label: { "en-US": "Device", "es-ES": "Dispositivo" },
    required: true,
    choices: { tool: "places_devices", input: {}, pick: devicesTaking(...actions) }
});

const readDevice = {
    tool: "places_devices",
    input: (options: Record<string, unknown>) => ({ deviceId: options.deviceId, stored: true })
};

const naturalRows = z.object({
    devices: z.array(
        z
            .object({
                kind: z.string().nullish(),
                state: z.string().nullish(),
                online: z.boolean(),
                gone: z.enum(["away", "back"]).nullish(),
                actions: z.array(z.string()),
                climate: z.object({ target: z.number().nullable() }).passthrough().nullish()
            })
            .passthrough()
    )
});

/** The icon a device kind is drawn with on a key. */
const KIND_ICONS: Readonly<Record<string, string>> = {
    light: "lightbulb",
    // A wall switch is how a light is wired far more often than anything else,
    // and its key showed the bulb before kinds were drawn; a bolt read as
    // "electricity" rather than the lamp the owner switches.
    switch: "lightbulb",
    outlet: "plug",
    climate: "snowflake",
    air: "fan",
    lock: "lock",
    opener: "door-open",
    appliance: "power"
};

/**
 * What pressing a device's own key does: what its owner would mean by it. On
 * and off flips; a door opens - the Open button, which unlocks and pulls the
 * latch; a lock with no latch to pull locks or unlocks. Null for a device that
 * takes none of those, which a key has nothing natural to do with.
 */
export function naturalAction(device: {
    readonly state?: string | null;
    readonly actions: readonly string[];
}): string | null {
    const takes = (action: string) => device.actions.includes(action);
    if (takes("turn-on") && takes("turn-off"))
        return device.state === "on" ? "turn-off" : "turn-on";
    if (takes("open")) return "open";
    if (takes("lock") && takes("unlock")) return device.state === "locked" ? "unlock" : "lock";
    return null;
}

/** A device on its own key: its kind's icon, on or off, the bolt of a lock and
 *  the temperature an air conditioner is set to. */
export function naturalState(structured: unknown, locale: Locale) {
    const parsed = naturalRows.safeParse(structured);
    const device = parsed.success ? parsed.data.devices[0] : undefined;
    if (!device) return { tone: "idle" as const };
    const icon = KIND_ICONS[device.kind ?? ""] ?? "power";
    const away = unavailable(device, locale);
    if (away) return { ...away, icon };
    if (device.state === "locked" || device.state === "unlocked") {
        const locked = device.state === "locked";
        return {
            tone: locked ? ("ok" as const) : ("warn" as const),
            on: locked,
            icon: locked ? "lock" : "lock-open",
            detail: wordsFor(BOLT[device.state], locale)
        };
    }
    const on = device.state === "on";
    const target = device.climate?.target;
    return {
        tone: on ? ("ok" as const) : ("idle" as const),
        on,
        icon,
        ...(on && typeof target === "number" ? { value: `${target}°` } : {})
    };
}

const privacyRows = z.object({
    targets: z.array(
        z
            .object({
                target: z.string(),
                label: z.string(),
                all: z.boolean(),
                some: z.number(),
                total: z.number()
            })
            .passthrough()
    )
});

const PRIVATE: LocaleWords = { "en-US": "Private", "es-ES": "Privada" };

/** A privacy key's face: on when every camera of the target is private, a
 *  count when only some are. */
export function privacyState(structured: unknown, locale: Locale) {
    const parsed = privacyRows.safeParse(structured);
    const row = parsed.success ? parsed.data.targets[0] : undefined;
    if (!row || row.total === 0) return { tone: "idle" as const, icon: "video" };
    if (row.all)
        return { tone: "ok" as const, on: true, icon: "video-off", detail: wordsFor(PRIVATE, locale) };
    if (row.some > 0)
        return {
            tone: "warn" as const,
            on: false,
            icon: "video-off",
            detail: `${row.some}/${row.total}`
        };
    return { tone: "idle" as const, on: false, icon: "video" };
}

/** What a privacy press shows at once: private when not every camera was,
 *  public otherwise - the same rule the press sends. */
export function privacyPress(state: DeckState, locale: Locale): DeckPress | undefined {
    if (state.tone === "bad") return undefined;
    return state.on
        ? { face: { tone: "idle", on: false, icon: "video" } }
        : { face: { tone: "ok", on: true, icon: "video-off", detail: wordsFor(PRIVATE, locale) } };
}

/** Every camera, zone and place, for the key's target picker. */
function privacyTargetChoices(structured: unknown) {
    const parsed = privacyRows.safeParse(structured);
    if (!parsed.success) return [];
    return parsed.data.targets.map((row) => ({
        value: row.target,
        label: row.target.startsWith("camera:") ? row.label : `${row.label} (${row.total})`
    }));
}

/** What a door shows while a command is on its way to it. */
const UNDER_WAY: Readonly<Record<"open" | "lock" | "unlock", LocaleWords>> = {
    open: { "en-US": "Opening", "es-ES": "Abriendo" },
    lock: { "en-US": "Locking", "es-ES": "Cerrando" },
    unlock: { "en-US": "Unlocking", "es-ES": "Soltando" }
};

/**
 * What a key shows the moment a command is pressed, before Polaris answers:
 * a switch already on or off, a door saying it is opening or locking. Nothing
 * for a command whose result a key cannot draw ahead of the device. `noop`
 * when the device already is where the command would put it - a lock pressed
 * to lock while locked - so nothing is sent. Opening a door is never one: it
 * shuts again behind whoever went through.
 */
export function commandPress(
    state: DeckState,
    command: string | null,
    locale: Locale
): DeckPress | undefined {
    if (!command || state.tone === "bad") return undefined;
    const bolt =
        state.detail === wordsFor(BOLT.locked, locale)
            ? "locked"
            : state.detail === wordsFor(BOLT.unlocked, locale)
              ? "unlocked"
              : null;
    if (command === "turn-on" || command === "turn-off") {
        const on = command === "turn-on";
        if (bolt === null && state.on === on) return { noop: true };
        const { value: _value, ...rest } = state;
        return { face: { ...(on ? state : rest), tone: on ? "ok" : "idle", on } };
    }
    if (command === "lock" || command === "unlock" || command === "open") {
        if (command === "lock" && bolt === "locked") return { noop: true };
        if (command === "unlock" && bolt === "unlocked") return { noop: true };
        return {
            face: {
                tone: "warn",
                on: command === "lock",
                icon: command === "open" ? "door-open" : command === "lock" ? "lock" : "lock-open",
                detail: wordsFor(UNDER_WAY[command], locale)
            }
        };
    }
    return undefined;
}

/** A thermostat's key, set to a new temperature: the number at once, and
 *  nothing sent when it already is set to it. */
export function targetPress(state: DeckState, target: number | null): DeckPress | undefined {
    if (target === null || !Number.isFinite(target) || state.tone === "bad") return undefined;
    if (state.value === `${target}°`) return { noop: true };
    return { face: { ...state, value: `${target}°` } };
}

const readingRows = z.object({
    devices: z.array(
        z
            .object({
                id: z.string(),
                name: z.string(),
                online: z.boolean(),
                gone: z.enum(["away", "back"]).nullish(),
                reading: z.object({ value: z.string(), unit: z.string() }).nullish()
            })
            .passthrough()
    )
});

/** Every device that reports a reading - a sensor, a plug's power - for a key
 *  that only shows it. */
export function readingDevices(structured: unknown) {
    const parsed = readingRows.safeParse(structured);
    if (!parsed.success) return [];
    return parsed.data.devices
        .filter((device) => device.reading)
        .map((device) => ({ value: device.id, label: device.name }));
}

/** A reading as a key draws it. */
export function readingState(structured: unknown, locale: Locale): DeckState {
    const parsed = readingRows.safeParse(structured);
    const device = parsed.success ? parsed.data.devices[0] : undefined;
    if (!device) return { tone: "idle" };
    const away = unavailable(device, locale);
    if (away) return away;
    return device.reading
        ? { tone: "ok", value: `${device.reading.value}${device.reading.unit}` }
        : { tone: "idle" };
}

/** The settings an air conditioner or a purifier is told by name. */
const SETTING_COMMANDS = ["set-mode", "set-fan"] as const;

const SETTING_WORDS: Readonly<
    Record<(typeof SETTING_COMMANDS)[number], LocaleWords>
> = {
    "set-mode": { "en-US": "Mode", "es-ES": "Modo" },
    "set-fan": { "en-US": "Fan speed", "es-ES": "Ventilador" }
};

const groupRows = z.object({
    groups: z.array(
        z
            .object({
                id: z.string(),
                name: z.string(),
                state: z.enum(["on", "off", "mixed"]),
                lights: z.array(
                    z.object({ state: z.string().nullish(), online: z.boolean() }).passthrough()
                )
            })
            .passthrough()
    )
});

/** One light group, as the tool lists it. */
function groupOf(structured: unknown, id: unknown) {
    const parsed = groupRows.safeParse(structured);
    return parsed.success ? parsed.data.groups.find((group) => group.id === id) : undefined;
}

/** Every light group, for a picker. */
function groupChoices(structured: unknown) {
    const parsed = groupRows.safeParse(structured);
    return parsed.success
        ? parsed.data.groups.map((group) => ({
              value: group.id,
              label: `${group.name} (${group.lights.length})`
          }))
        : [];
}

/** What a set of switchable things is, as a key draws it: all on, none, or
 *  some - the count shown, and a press made to finish the job. */
function setFace(on: number, total: number) {
    if (total === 0) return { tone: "idle" as const };
    if (on === total) return { tone: "ok" as const, on: true };
    if (on === 0) return { tone: "idle" as const, on: false };
    return { tone: "warn" as const, on: false, value: `${on}/${total}` };
}

/** A light group's key: lit when every light is, a count when some are. A
 *  group none of whose lights answers says so. */
export function groupState(
    structured: unknown,
    locale: Locale,
    options?: Record<string, unknown>
) {
    const group = groupOf(structured, options?.group);
    if (!group) return { tone: "idle" as const, icon: "lightbulb" };
    const answering = group.lights.filter((light) => light.online);
    if (answering.length === 0)
        return { tone: "bad" as const, icon: "lightbulb", detail: wordsFor(OFFLINE, locale) };
    const lit = answering.filter((light) => light.state === "on").length;
    return { ...setFace(lit, answering.length), icon: "lightbulb" };
}

/** What a group's key does when pressed: off when every light is on, on
 *  otherwise, so a half-lit room is made whole rather than flipped both ways. */
export function groupNext(structured: unknown, id: unknown): "turn-on" | "turn-off" | null {
    const group = groupOf(structured, id);
    if (!group) return null;
    return group.state === "on" ? "turn-off" : "turn-on";
}

/** The most devices one key switches, as the tool takes. */
const SWITCH_LIMIT = 20;

/** The ids a key's device list holds, from its stored comma-separated text. */
const deviceList = z
    .string()
    .max(1000)
    .transform((text) =>
        text
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean)
    )
    .pipe(z.array(z.string().uuid()).min(1).max(SWITCH_LIMIT));

const SWITCH_COMMANDS = ["toggle", "turn-on", "turn-off"] as const;

const SWITCH_WORDS: Readonly<Record<(typeof SWITCH_COMMANDS)[number], LocaleWords>> = {
    toggle: { "en-US": "Toggle", "es-ES": "Alternar" },
    "turn-on": COMMAND_WORDS["turn-on"],
    "turn-off": COMMAND_WORDS["turn-off"]
};

/** The devices of a key's list that can be switched now, from what
 *  `places_devices` answered. */
function switchable(structured: unknown, ids: readonly string[]) {
    const parsed = deviceRows.safeParse(structured);
    if (!parsed.success) return { known: 0, ready: [] as { state?: string | null }[] };
    const wanted = new Set(ids);
    const rows = parsed.data.devices.filter((device) => wanted.has(device.id));
    return {
        known: rows.length,
        ready: rows.filter(
            (device) => device.online && !device.gone && device.actions.includes("turn-on")
        )
    };
}

/** Several devices as one key: lit when all are, a count when some are; the
 *  ones that cannot answer are left out of the count, and a key of nothing
 *  but those says so. */
export function devicesState(
    structured: unknown,
    locale: Locale,
    options?: Record<string, unknown>
) {
    const ids = Array.isArray(options?.deviceIds) ? (options.deviceIds as string[]) : [];
    const { known, ready } = switchable(structured, ids);
    if (known === 0) return { tone: "idle" as const, icon: "power" };
    if (ready.length === 0)
        return { tone: "bad" as const, icon: "power", detail: wordsFor(OFFLINE, locale) };
    return {
        ...setFace(ready.filter((device) => device.state === "on").length, ready.length),
        icon: "power"
    };
}

/** What a several-devices key sends: its own command, or for a toggle the
 *  opposite of all-on - on, unless every one already is. */
export function devicesNext(
    command: unknown,
    structured: unknown,
    ids: readonly string[]
): "turn-on" | "turn-off" | null {
    if (command === "turn-on" || command === "turn-off") return command;
    const { ready } = switchable(structured, ids);
    if (ready.length === 0) return null;
    return ready.every((device) => device.state === "on") ? "turn-off" : "turn-on";
}

/** What a switch of several shows the moment it is pressed. */
function switchPress(
    next: "turn-on" | "turn-off" | null,
    state: DeckState
): DeckPress | undefined {
    if (!next || state.tone === "bad") return undefined;
    const icon = state.icon ? { icon: state.icon } : {};
    return next === "turn-on"
        ? { face: { tone: "ok", on: true, ...icon } }
        : { face: { tone: "idle", on: false, ...icon } };
}

/**
 * What a press asks a device for. `on` is where the key showed it going, sent
 * by the plugin, and wins: the same press sent twice then lands in the same
 * place, where flipping what is stored would put it back. Without it (an
 * older plugin) the press goes from what is stored, as it always did.
 */
export function switchTo(
    on: boolean | undefined,
    fromStored: "turn-on" | "turn-off" | null
): "turn-on" | "turn-off" | null {
    if (typeof on === "boolean") return on ? "turn-on" : "turn-off";
    return fromStored;
}

/** A device's own key: on or off, or for a lock locked or not, as the key
 *  showed it going; anything else (an opener) as the device has it. */
export function naturalTo(
    device: { readonly state?: string | null; readonly actions: readonly string[] },
    on: boolean | undefined
): string | null {
    const natural = naturalAction(device);
    if (typeof on !== "boolean") return natural;
    if (natural === "turn-on" || natural === "turn-off") return on ? "turn-on" : "turn-off";
    if (natural === "lock" || natural === "unlock") return on ? "lock" : "unlock";
    return natural;
}

/** A key answers as soon as its command is sent - it draws the result
 *  itself, and the state stream brings what the device confirms. Waiting
 *  for that here kept a press open for up to eight seconds more, long enough
 *  for the plugin to give up on its address and send the press again. */
function answeringAtOnce(action: AppDeckAction): AppDeckAction {
    if (action.run.tool !== "places_device_control") return action;
    const input = action.run.input;
    return {
        ...action,
        run: {
            ...action.run,
            input: (options, press) => {
                const sent = input(options, press);
                return sent && typeof sent === "object" ? { ...sent, wait: false } : sent;
            }
        }
    };
}

export function placesDeckActions(): readonly AppDeckAction[] {
    return everyPlacesAction().map(answeringAtOnce);
}

function everyPlacesAction(): AppDeckAction[] {
    return [
        {
            id: "places.device",
            kind: "toggle",
            area: "places",
            icon: "house",
            label: { "en-US": "A device, its own key", "es-ES": "Un aparato, su tecla" },
            scope: "home.control",
            options: z.object({ deviceId: z.string().uuid() }),
            fields: [
                {
                    name: "deviceId",
                    type: "choice",
                    label: { "en-US": "Device", "es-ES": "Dispositivo" },
                    required: true,
                    choices: { tool: "places_devices", input: {}, pick: operableDevices }
                }
            ],
            // What it does is read from the device on every press, so a light
            // turns off when it is on and a door opens, whatever the key last
            // showed. The tool checks the person may work it, as the panel does.
            run: {
                tool: "places_device_control",
                input: (options, press) => {
                    const parsed = naturalRows.safeParse(press.read);
                    const device = parsed.success ? parsed.data.devices[0] : undefined;
                    const action = device ? naturalTo(device, press.on) : null;
                    return action ? { deviceId: options.deviceId, action } : null;
                }
            },
            read: {
                ...readDevice,
                pick: naturalState,
                press: (state, _options, structured, locale) => {
                    const parsed = naturalRows.safeParse(structured);
                    const device = parsed.success ? parsed.data.devices[0] : undefined;
                    const press = commandPress(
                        state,
                        device ? naturalAction(device) : null,
                        locale
                    );
                    // What its own key does follows the device, so it is never
                    // already done.
                    return press?.noop ? undefined : press;
                }
            }
        },
        {
            id: "places.door",
            kind: "run",
            area: "places",
            icon: "door-open",
            label: { "en-US": "Open or lock a door", "es-ES": "Abrir o cerrar puerta" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                command: z.enum(DOOR_COMMANDS).default("open")
            }),
            // The doors this person may work: the tool checks it again, as the
            // device panel does, on every press.
            // A lock and an opener both: an opener takes only Open, and the
            // tool refuses it a lock, in words, as the panel would.
            fields: [deviceField("lock", "open"), commandField(DOOR_COMMANDS)],
            run: {
                tool: "places_device_control",
                input: (options) => ({ deviceId: options.deviceId, action: options.command })
            },
            read: {
                ...readDevice,
                pick: lockState,
                press: (state, options, _structured, locale) =>
                    commandPress(state, String(options.command ?? "open"), locale)
            }
        },
        {
            id: "places.device-command",
            kind: "run",
            area: "places",
            icon: "power",
            label: { "en-US": "Send a device command", "es-ES": "Dar orden a un aparato" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                command: z.enum(PLAIN_COMMANDS)
            }),
            fields: [
                {
                    name: "deviceId",
                    type: "choice",
                    label: { "en-US": "Device", "es-ES": "Dispositivo" },
                    required: true,
                    choices: { tool: "places_devices", input: {}, pick: operableDevices }
                },
                commandField(PLAIN_COMMANDS)
            ],
            run: {
                tool: "places_device_control",
                input: (options) => ({ deviceId: options.deviceId, action: options.command })
            },
            read: {
                ...readDevice,
                pick: deviceState,
                press: (state, options, _structured, locale) =>
                    commandPress(state, String(options.command ?? ""), locale)
            }
        },
        {
            id: "places.temperature-step",
            kind: "run",
            area: "places",
            icon: "thermometer",
            label: { "en-US": "Temperature up or down", "es-ES": "Subir o bajar grados" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                change: z.number().min(-10).max(10).default(1)
            }),
            fields: [
                deviceField("set-temperature"),
                {
                    name: "change",
                    type: "number",
                    label: { "en-US": "Degrees (+/-)", "es-ES": "Grados (+/-)" },
                    required: true,
                    min: -10,
                    max: 10
                }
            ],
            // From the temperature it is set to now, which the press reads
            // first; one that has never reported one has nothing to move from.
            run: {
                tool: "places_device_control",
                input: (options, press) => {
                    const climate = climateOf(press.read)?.climate;
                    if (typeof climate?.target !== "number") return null;
                    return {
                        deviceId: options.deviceId,
                        action: "set-temperature",
                        target: clampTarget(climate.target + Number(options.change), climate)
                    };
                }
            },
            read: {
                ...readDevice,
                pick: climateState,
                press: (state, options, structured) => {
                    const climate = climateOf(structured)?.climate;
                    if (typeof climate?.target !== "number") return undefined;
                    return targetPress(
                        state,
                        clampTarget(climate.target + Number(options.change), climate)
                    );
                }
            }
        },
        {
            id: "places.temperature-set",
            kind: "run",
            area: "places",
            icon: "thermometer",
            label: { "en-US": "Set a temperature", "es-ES": "Fijar temperatura" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                target: z.number().min(-50).max(150)
            }),
            fields: [
                deviceField("set-temperature"),
                {
                    name: "target",
                    type: "number",
                    label: { "en-US": "Temperature", "es-ES": "Temperatura" },
                    required: true,
                    min: -50,
                    max: 150
                }
            ],
            run: {
                tool: "places_device_control",
                input: (options, press) => ({
                    deviceId: options.deviceId,
                    action: "set-temperature",
                    target: clampTarget(Number(options.target), climateOf(press.read)?.climate)
                })
            },
            read: {
                ...readDevice,
                pick: climateState,
                press: (state, options, structured) =>
                    targetPress(
                        state,
                        clampTarget(Number(options.target), climateOf(structured)?.climate)
                    )
            }
        },
        {
            id: "places.climate",
            kind: "dial",
            area: "places",
            icon: "thermometer",
            label: { "en-US": "Air conditioner", "es-ES": "Aire acondicionado" },
            scope: "home.control",
            // Turned, the temperature, half a degree a tick; pushed, on or off.
            dial: { min: 16, max: 30, step: 0.5 },
            options: z.object({
                deviceId: z.string().uuid(),
                level: z.number().min(-50).max(150).default(22)
            }),
            fields: [deviceField("set-temperature")],
            run: {
                tool: "places_device_control",
                input: (options, press) =>
                    press.push
                        ? {
                              deviceId: options.deviceId,
                              action: press.current?.on ? "turn-off" : "turn-on"
                          }
                        : {
                              deviceId: options.deviceId,
                              action: "set-temperature",
                              target: clampTarget(
                                  Number(options.level),
                                  climateOf(press.read)?.climate
                              )
                          }
            },
            read: {
                ...readDevice,
                pick: climateState,
                // A turn landing on the temperature it is already set to sends
                // nothing; a push is on or off, and always does something.
                press: (state, options, structured) =>
                    targetPress(
                        state,
                        clampTarget(Number(options.level), climateOf(structured)?.climate)
                    )
            }
        },
        {
            id: "places.device-toggle",
            kind: "toggle",
            area: "places",
            icon: "lightbulb",
            label: { "en-US": "Switch a device", "es-ES": "Encender o apagar" },
            scope: "home.control",
            options: z.object({ deviceId: z.string().uuid() }),
            fields: [deviceField("turn-on")],
            run: {
                tool: "places_device_control",
                input: (options, press) => ({
                    deviceId: options.deviceId,
                    action: switchTo(press.on, press.current?.on ? "turn-off" : "turn-on")
                })
            },
            read: {
                tool: "places_devices",
                input: (options) => ({ deviceId: options.deviceId, stored: true }),
                pick: switchState,
                press: (state, _options, _structured, locale) =>
                    typeof state.on === "boolean"
                        ? commandPress(state, state.on ? "turn-off" : "turn-on", locale)
                        : undefined
            }
        },
        {
            id: "places.light-group",
            kind: "toggle",
            area: "places",
            icon: "lightbulb",
            label: {
                "en-US": "Switch a light group",
                "es-ES": "Encender o apagar un grupo de luces"
            },
            scope: "home.control",
            options: z.object({ group: z.string().uuid() }),
            fields: [
                {
                    name: "group",
                    type: "choice",
                    label: { "en-US": "Light group", "es-ES": "Grupo de luces" },
                    required: true,
                    choices: { tool: "places_light_groups", input: {}, pick: groupChoices }
                }
            ],
            // The group's own state, read on every press: off when every light
            // is on, on otherwise. The tool checks each light as the panel does.
            run: {
                tool: "places_light_group_control",
                input: (options, press) => {
                    const action = switchTo(press.on, groupNext(press.read, options.group));
                    return action ? { group: options.group, action } : null;
                }
            },
            read: {
                tool: "places_light_groups",
                input: () => ({}),
                pick: groupState,
                press: (state, options, structured) =>
                    switchPress(groupNext(structured, options.group), state)
            }
        },
        {
            id: "places.devices-switch",
            kind: "toggle",
            area: "places",
            icon: "power",
            label: {
                "en-US": "Switch several devices",
                "es-ES": "Encender o apagar varios"
            },
            scope: "home.control",
            options: z.object({
                deviceIds: deviceList,
                command: z.enum(SWITCH_COMMANDS).default("toggle")
            }),
            fields: [
                {
                    name: "deviceIds",
                    type: "choice",
                    multiple: true,
                    label: { "en-US": "Devices", "es-ES": "Dispositivos" },
                    required: true,
                    choices: { tool: "places_devices", input: {}, pick: devicesTaking("turn-on") }
                },
                {
                    name: "command",
                    type: "choice",
                    label: { "en-US": "Command", "es-ES": "Orden" },
                    required: true,
                    fixed: SWITCH_COMMANDS.map((value) => ({ value, label: SWITCH_WORDS[value] }))
                }
            ],
            // Every device in one call, so a room does not light up a lamp at a
            // time; the tool checks each one as the panel does and names the
            // ones it skipped.
            run: {
                tool: "places_devices_switch",
                input: (options, press) => {
                    const ids = options.deviceIds as string[];
                    // A key set to one command always sends it; a toggle goes
                    // where the key showed it going.
                    const action =
                        options.command === "toggle"
                            ? switchTo(press.on, devicesNext(options.command, press.read, ids))
                            : devicesNext(options.command, press.read, ids);
                    return action ? { deviceIds: ids, action } : null;
                }
            },
            read: {
                tool: "places_devices",
                input: () => ({ stored: true }),
                pick: devicesState,
                press: (state, options, structured) =>
                    switchPress(
                        devicesNext(options.command, structured, options.deviceIds as string[]),
                        state
                    )
            }
        },
        {
            id: "places.brightness",
            kind: "dial",
            area: "places",
            icon: "sun",
            label: { "en-US": "Light brightness", "es-ES": "Brillo de una luz" },
            scope: "home.control",
            // The level is the dial's own: the plugin turns it and sends where
            // it landed, so a burst of ticks is one command, not twenty.
            options: z.object({
                deviceId: z.string().uuid(),
                level: z.number().int().min(1).max(100).default(50)
            }),
            fields: [deviceField("set-brightness")],
            run: {
                tool: "places_device_control",
                input: (options, press) =>
                    press.push
                        ? pushed(options, press.current?.on)
                        : {
                              deviceId: options.deviceId,
                              action: "set-brightness",
                              level: options.level
                          }
            },
            read: {
                tool: "places_devices",
                input: (options) => ({ deviceId: options.deviceId, stored: true }),
                pick: brightnessState
            }
        },
        ...levelDials(),
        ...anyLevel(),
        {
            id: "places.light-white",
            kind: "run",
            area: "places",
            icon: "sun",
            label: { "en-US": "Light warmth", "es-ES": "Tono de una luz" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                kelvin: z.number().int().min(1000).max(12000).default(2700)
            }),
            fields: [
                deviceField("set-color-temp"),
                {
                    name: "kelvin",
                    type: "number",
                    label: { "en-US": "Kelvin (2700 warm)", "es-ES": "Kelvin (2700 cálida)" },
                    required: true,
                    min: 1000,
                    max: 12000
                }
            ],
            // A bulb outside its own range is refused by the tool, in words.
            run: {
                tool: "places_device_control",
                input: (options) => ({
                    deviceId: options.deviceId,
                    action: "set-color-temp",
                    kelvin: options.kelvin
                })
            },
            read: { ...readDevice, pick: deviceState }
        },
        {
            id: "places.light-color",
            kind: "run",
            area: "places",
            icon: "lightbulb",
            label: { "en-US": "Light color", "es-ES": "Color de una luz" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                hue: z.number().min(0).max(360).default(0),
                saturation: z.number().min(0).max(100).default(100)
            }),
            fields: [
                deviceField("set-color"),
                {
                    name: "hue",
                    type: "number",
                    label: { "en-US": "Hue (0 to 360)", "es-ES": "Tono (0 a 360)" },
                    required: true,
                    min: 0,
                    max: 360
                },
                {
                    name: "saturation",
                    type: "number",
                    label: { "en-US": "Saturation (%)", "es-ES": "Saturación (%)" },
                    required: true,
                    min: 0,
                    max: 100
                }
            ],
            run: {
                tool: "places_device_control",
                input: (options) => ({
                    deviceId: options.deviceId,
                    action: "set-color",
                    hue: options.hue,
                    saturation: options.saturation
                })
            },
            read: { ...readDevice, pick: deviceState }
        },
        {
            id: "places.device-setting",
            kind: "run",
            area: "places",
            icon: "fan",
            label: { "en-US": "Set a mode or fan", "es-ES": "Fijar modo o ventilador" },
            scope: "home.control",
            options: z.object({
                deviceId: z.string().uuid(),
                command: z.enum(SETTING_COMMANDS),
                value: z.string().trim().min(1).max(40)
            }),
            fields: [
                deviceField(...SETTING_COMMANDS),
                {
                    name: "command",
                    type: "choice",
                    label: { "en-US": "Setting", "es-ES": "Ajuste" },
                    required: true,
                    fixed: SETTING_COMMANDS.map((value) => ({ value, label: SETTING_WORDS[value] }))
                },
                {
                    name: "value",
                    type: "text",
                    label: {
                        "en-US": "Value (cool, auto, high)",
                        "es-ES": "Valor (cool, auto, high)"
                    },
                    required: true
                }
            ],
            // The device names its own modes and speeds; one it lacks is
            // refused by the tool in words.
            run: {
                tool: "places_device_control",
                input: (options) =>
                    options.command === "set-fan"
                        ? { deviceId: options.deviceId, action: "set-fan", fan: options.value }
                        : { deviceId: options.deviceId, action: "set-mode", mode: options.value }
            },
            read: { ...readDevice, pick: deviceState }
        },
        {
            id: "places.reading",
            kind: "state",
            area: "places",
            icon: "thermometer",
            label: { "en-US": "A sensor's reading", "es-ES": "Lectura de un sensor" },
            scope: "home.read",
            options: z.object({ deviceId: z.string().uuid() }),
            fields: [
                {
                    name: "deviceId",
                    type: "choice",
                    label: { "en-US": "Device", "es-ES": "Dispositivo" },
                    required: true,
                    choices: { tool: "places_devices", input: {}, pick: readingDevices }
                }
            ],
            // Only shown: a press opens Polaris, as any key that shows does.
            run: { tool: "places_devices", input: () => null },
            read: { ...readDevice, pick: readingState }
        },
        {
            id: "places.camera-privacy",
            kind: "toggle",
            area: "places",
            icon: "video-off",
            label: { "en-US": "Camera privacy", "es-ES": "Privacidad cámaras" },
            scope: "home.control",
            options: z.object({ target: z.string().min(1).max(300) }),
            fields: [
                {
                    name: "target",
                    type: "choice",
                    label: { "en-US": "Cameras", "es-ES": "Cámaras" },
                    required: true,
                    choices: {
                        tool: "places_camera_privacy",
                        input: {},
                        pick: privacyTargetChoices
                    }
                }
            ],
            // Private unless every camera already is, so a half-private zone
            // is made whole rather than flipped both ways.
            run: {
                tool: "places_camera_privacy_set",
                input: (options, press) => ({
                    target: options.target,
                    private: press.on ?? !press.current?.on
                })
            },
            read: {
                tool: "places_camera_privacy",
                input: (options) => ({ target: options.target }),
                pick: privacyState,
                press: (state, _options, _structured, locale) => privacyPress(state, locale)
            }
        },
        {
            id: "places.scene",
            kind: "toggle",
            area: "places",
            icon: "play",
            label: { "en-US": "Scene", "es-ES": "Escena" },
            scope: "home.control",
            options: z.object({ scene: z.string().uuid() }),
            fields: [
                {
                    name: "scene",
                    type: "choice",
                    label: { "en-US": "Scene", "es-ES": "Escena" },
                    required: true,
                    choices: {
                        tool: "places_scenes",
                        input: {},
                        pick: (structured) => {
                            const parsed = sceneRows.safeParse(structured);
                            return parsed.success
                                ? parsed.data.scenes.map((row) => ({
                                      value: row.id,
                                      label: row.name
                                  }))
                                : [];
                        }
                    }
                }
            ],
            run: {
                tool: "places_scene_set",
                input: (options, press) => ({
                    scene: options.scene,
                    on: press.on ?? !press.current?.on
                })
            },
            read: {
                tool: "places_scenes",
                input: () => ({}),
                pick: (structured, _locale, options) => {
                    const parsed = sceneRows.safeParse(structured);
                    const row = parsed.success
                        ? parsed.data.scenes.find((each) => each.id === options?.scene)
                        : undefined;
                    if (!row) return { tone: "idle" as const, icon: "play" };
                    return row.active
                        ? { tone: "ok" as const, on: true, icon: "play" }
                        : { tone: "idle" as const, on: false, icon: "play" };
                },
                press: (state) =>
                    state.on
                        ? { face: { tone: "idle" as const, on: false, icon: "play" } }
                        : { face: { tone: "ok" as const, on: true, icon: "play" } }
            }
        },
        {
            id: "places.routine-run",
            kind: "run",
            area: "places",
            icon: "play",
            label: { "en-US": "Run a routine", "es-ES": "Ejecutar una rutina" },
            scope: "home.manage",
            options: z.object({ routineId: z.string().uuid() }),
            fields: [
                {
                    name: "routineId",
                    type: "choice",
                    label: { "en-US": "Routine", "es-ES": "Rutina" },
                    required: true,
                    choices: {
                        tool: "places_routines",
                        input: {},
                        pick: (structured) => {
                            const parsed = routineRows.safeParse(structured);
                            return parsed.success
                                ? parsed.data.routines.map((row) => ({
                                      value: row.id,
                                      label: row.name
                                  }))
                                : [];
                        }
                    }
                }
            ],
            run: {
                tool: "places_routine_run",
                input: (options) => ({ routineId: options.routineId })
            }
        }
    ];
}
